const { isDate } = require("./drawdown-vxn-study");
const { fillTrace } = require("./top-up-burst-study");
const { fundingSchedule } = require("./top-up-local-reset-review");
const { priorDrawdowns, firstPullbackLag } = require("./top-up-pullback-ladder");

const EXTRA = 20000, LEVELS = [7.5, 10], PAYDAYS = [1, 14, 28], LOTS = [4000, 80000];
const TIGHT = "2026-07-21", RECENT = "2025-01-01", EPS = 1e-8;

function feeHeadroom(larger, reference) {
  if (larger.overflowMarked <= 0) return { status: "no_incremental_capacity_used", maxSurchargeBps: null };
  if (larger.value <= reference.value) return { status: "no_positive_capacity_edge", maxSurchargeBps: null };
  const needed = reference.value - (larger.value - larger.overflowMarked);
  if (!(needed > 0)) return { status: "no_finite_limit_under_model", maxSurchargeBps: null };
  return { status: "estimated", maxSurchargeBps: 10000 * (larger.overflowMarked / needed - 1) };
}

function replayCapacityTiming({ rows, depths, schedules, lot }) {
  if (!schedules.length) return { status: "no_mature_months", months: 0 };
  if (!Number.isSafeInteger(lot) || lot < 2 || rows.length !== depths.length ||
      schedules.some(({ index }, i) => !Number.isInteger(index) || !rows[index] ||
        (i > 0 && index <= schedules[i - 1].index))) {
    throw new Error("Require unique observed funding dates and one depth per dealing day");
  }
  const indices = new Set(schedules.map(({ index }) => index));
  const plan = rows.map((row, i) => ({ ...row, i, deposit: indices.has(i) }));
  const total = schedules.length * lot;
  const trace = (extra, waits) => {
    const steps = plan.map((row) => ({ ...row, headroom: row.headroom + extra }));
    const priced = fillTrace(steps, lot, { reservePercent: 50, purchaseFeeBps: 0 }, waits);
    let cash = 0, cashDays = 0, overflowMarked = 0, overflowCents = 0, overflowDays = 0;
    for (const [i, step] of plan.entries()) {
      const filled = priced.amounts[i];
      cash += (step.deposit ? lot : 0) - filled;
      if (cash < 0 || filled > steps[i].headroom || (filled > 0 && filled < step.minOrderCents)) {
        throw new Error("Historical fill exceeded available modeled cash or order capacity");
      }
      if (i + 1 < plan.length) cashDays += cash;
      const overflow = Math.max(0, filled - step.headroom);
      if (overflow) {
        overflowCents += overflow;
        overflowDays++;
        overflowMarked += overflow / step.nav * plan.at(-1).nav;
      }
    }
    if (cash + priced.invested !== total) throw new Error("Historical principal did not reconcile");
    return { value: priced.markedFundCents, matched: priced.invested === total,
      months: schedules.length, investedCents: priced.invested, cashDays: cashDays / total, overflowCents, overflowDays, overflowMarked };
  };
  const base = trace(0);
  const extraFirst = trace(EXTRA);
  const timing = Object.fromEntries(LEVELS.map((level) => [level, schedules.map(({ index }) => firstPullbackLag(depths, index, level))]));
  const rated = Object.fromEntries(LEVELS.map((level) => [level, { dated: trace(0, timing[level]), expanded: trace(EXTRA, timing[level]) }]));
  const jointlyMatched = [base, extraFirst, ...Object.values(rated).flatMap(({ dated, expanded }) => [dated, expanded])]
    .every(({ matched }) => matched);
  const edge = (a, b) => jointlyMatched ? (a.value - b.value) / base.value * 100 : null;
  const capacity = edge(extraFirst, base);
  const factor = Object.fromEntries(Object.entries(rated).map(([level, { dated, expanded }]) => {
    const delay = edge(dated, base), combined = edge(expanded, base);
    const interaction = jointlyMatched ? combined - capacity - delay : null;
    const effectWhileWaiting = edge(expanded, dated);
    if (jointlyMatched && Math.abs(capacity + interaction - effectWhileWaiting) > EPS) {
      throw new Error("Timing and capacity effects must reconcile on the common earliest baseline");
    }
    return [level, { timingAtDatedCapacityPoints: delay, capacityWhileTimingPoints: effectWhileWaiting,
      capacityTimingInteractionPoints: interaction, combinedVsDatedEarliestPoints: combined,
      dated, expanded, feeLimitOnIncrementalCapacity: jointlyMatched ? feeHeadroom(expanded, dated) : null }];
  }));
  return { status: jointlyMatched ? "scored" : "unmatched_principal", months: schedules.length, total,
    mark: plan.at(-1).date, datedEarliest: base, expandedEarliest: extraFirst,
    earliestCashDaysSaved: base.cashDays - extraFirst.cashDays, capacityAtEarliestPoints: capacity,
    feeLimitOnEarliestIncrementalCapacity: jointlyMatched ? feeHeadroom(extraFirst, base) : null, factors: factor };
}

function auditPullbackCapacity({ market, rows, from }) {
  const dated = (items) => Array.isArray(items) && items.length && items.every(({ date }, i) =>
    isDate(date) && (!i || date > items[i - 1].date));
  if (!isDate(from) || !dated(rows) || !dated(market) || market.filter(({ date }) => date < from).length < 252 ||
      market.some(({ adjustedClose }) => !Number.isFinite(adjustedClose) || adjustedClose <= 0) ||
      rows.some(({ date, nav, minOrderCents, headroom }) => date < from || date > market.at(-1).date ||
        !Number.isFinite(nav) || nav <= 0 || !Number.isSafeInteger(headroom) || headroom < 0 ||
        headroom > Number.MAX_SAFE_INTEGER - EXTRA || !Number.isSafeInteger(minOrderCents) || minOrderCents < 1)) {
    throw new Error("Require modeled announcement capacity, known NAV and a full prior-close history");
  }
  const through = rows.at(-1).date;
  const periods = { all: from, since2025: RECENT, lowLimitPeriod: TIGHT };
  const panels = Object.entries(periods).flatMap(([key, start]) => {
    const eligible = start < from ? from : start;
    const grid = rows.filter(({ date }) => date >= eligible);
    if (!grid.length) return [];
    const depths = priorDrawdowns(grid, market);
    return [[key, { from: eligible, through, lots: Object.fromEntries(LOTS.map((lot) => [lot,
      Object.fromEntries(PAYDAYS.map((day) => [day, replayCapacityTiming({ rows: grid, depths, lot,
        schedules: fundingSchedule(grid, eligible, through, String(day).padStart(2, "0")) })]))])) }]];
  });
  return { scope: "historical_factorial_extra_capacity_never_real_channel_or_eligible_cash", extraCapacityCents: EXTRA,
    byPeriod: Object.fromEntries(panels) };
}

module.exports = { auditPullbackCapacity, replayCapacityTiming, feeHeadroom };
