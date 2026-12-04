const { createHash } = require("node:crypto");
const { isDate } = require("./drawdown-vxn-study");
const { fillTrace } = require("./top-up-burst-study");
const { rotatedComparators, fundingSchedule } = require("./top-up-local-reset-review");

const LEVELS = [5, 7.5, 10, 15, 20];
const WAIT = 22, SETTLEMENT = 5, LOOKBACK = 252, EPS = 1e-9;
const days = [1, 14, 28];
const mean = (xs) => xs.length ? xs.reduce((sum, n) => sum + n, 0) / xs.length : null;

function priorDrawdowns(rows, market) {
  const peaks = [];
  const depths = market.map(({ adjustedClose }, i) => {
    while (peaks.length && peaks[0] <= i - LOOKBACK) peaks.shift();
    while (peaks.length && market[peaks.at(-1)].adjustedClose <= adjustedClose) peaks.pop();
    peaks.push(i);
    return i + 1 < LOOKBACK ? null : 100 * (1 - adjustedClose / market[peaks[0]].adjustedClose);
  });
  let known = -1;
  return rows.map(({ date }) => {
    while (market[known + 1]?.date < date) known++;
    return depths[known] ?? null;
  });
}

function firstPullbackLag(depths, start, level) {
  for (let lag = 0; lag < WAIT; lag++) {
    if (!Number.isFinite(depths[start + lag])) throw new Error("Every decision needs the full historical lookback");
    if (depths[start + lag] >= level - EPS) return lag;
  }
  return WAIT;
}

function replayLane(rows, depths, schedule, size, checkOmission, auditFills) {
  const arrivals = schedule.map(({ index }) => index);
  if (!arrivals.length) return { months: 0, status: "no_complete_months" };
  const first = arrivals[0], last = arrivals.at(-1) + WAIT + SETTLEMENT;
  const deposits = new Set(arrivals);
  const plan = rows.slice(first, last + 1).map((row, i) => ({ ...row, i, deposit: deposits.has(first + i) }));
  const principal = size * arrivals.length;
  const price = (lags, audit = false) => {
    const { amounts, invested, markedFundCents } = fillTrace(plan, size, { reservePercent: 50, purchaseFeeBps: 0 }, lags);
    let cash = 0, cashDayTotal = 0;
    for (const { i, deposit } of plan) {
      cash += (deposit ? size : 0) - amounts[i];
      cashDayTotal += cash;
    }
    if (cash + invested !== principal) throw new Error("Principal does not reconcile to simulated cash and fills");
    const fillsSha256 = audit ? createHash("sha256").update(JSON.stringify(
      amounts.flatMap((amount, i) => amount ? [[plan[i].date, amount]] : [])
    )).digest("hex") : null;
    return { invested, value: markedFundCents, meanActualCashDays: cashDayTotal / principal, ...(audit ? { fillsSha256 } : {}) };
  };
  const earliest = price(undefined, auditFills);
  const fixedLags = arrivals.map(() => WAIT);
  const fixed = price(fixedLags, auditFills);
  const edge = (value, reference) => (value / reference - 1) * 100;
  const policies = Object.fromEntries(LEVELS.map((level) => {
    const lags = arrivals.map((i) => firstPullbackLag(depths, i, level));
    const actual = price(lags, auditFills);
    const blind = rotatedComparators(fixedLags, lags).map((delays) => price(delays));
    const matched = earliest.invested === principal && fixed.invested === principal && actual.invested === principal;
    const matchedBlind = matched && blind.length && blind.every(({ invested }) => invested === principal);
    const omissions = checkOmission && matched ? lags.flatMap((lag, i) => {
      if (!lag) return [];
      const scenario = price(lags.map((current, j) => j === i ? 0 : current));
      return [{ arrival: rows[arrivals[i]].date,
        versusEarliestPercent: scenario.invested === principal ? edge(scenario.value, earliest.value) : null }];
    }) : [];
    const least = omissions.every(({ versusEarliestPercent }) => Number.isFinite(versusEarliestPercent))
      ? omissions.reduce((worst, row) => !worst || row.versusEarliestPercent < worst.versusEarliestPercent ? row : worst, null)
      : null;
    return [level, { immediateReviews: lags.filter((n) => n === 0).length,
      reviewsAfterArrival: lags.filter((n) => n > 0 && n < WAIT).length,
      deadlineFills: lags.filter((n) => n === WAIT).length, meanPlannedTailWait: mean(lags),
      meanActualCashDays: actual.meanActualCashDays, investedCents: actual.invested,
      versusEarliestPercent: matched ? edge(actual.value, earliest.value) : null,
      versusFixedPercent: matched ? edge(actual.value, fixed.value) : null,
      blindControls: blind.length,
      versusBlindPercent: matchedBlind ? edge(actual.value, mean(blind.map(({ value }) => value))) : null,
      blindMeanActualCashDays: mean(blind.map(({ meanActualCashDays }) => meanActualCashDays)),
      ...(auditFills ? { fillsSha256: actual.fillsSha256 } : {}),
      ...(checkOmission ? { cancelledSingleWaits: omissions.length, worstSingleCancellation: least } : {}) }];
  }));
  return { months: arrivals.length, status: earliest.invested === principal ? "priced_baseline" : "unmatched_baseline",
    first: rows[first].date, mark: rows[last].date, principalCents: principal,
    ...(auditFills ? { nominalDeposits: schedule.map(({ nominal }) => nominal) } : {}),
    earliest, fixed, policies };
}

function buildPullbackLadder({ market, rows, from, size = 4000, auditFills = false }) {
  const sorted = (series) => Array.isArray(series) && series.length && series.every(({ date }, i) =>
    isDate(date) && (!i || date > series[i - 1].date));
  if (!isDate(from) || !sorted(market) || !sorted(rows) || !Number.isSafeInteger(size) || size < 2 ||
      market.filter(({ date }) => date < from).length < LOOKBACK ||
      market.some(({ adjustedClose }) => !Number.isFinite(adjustedClose) || adjustedClose <= 0) ||
      rows.some(({ date, nav, headroom, minOrderCents }) => date < from || date > market.at(-1).date ||
        !Number.isFinite(nav) || nav <= 0 || !(headroom === Infinity || Number.isSafeInteger(headroom) && headroom >= 0) ||
        !Number.isSafeInteger(minOrderCents) || minOrderCents <= 0)) throw new Error("Require ordered dealing days, capacities and 252 prior closes");
  const through = rows.at(-1).date;
  const depths = priorDrawdowns(rows, market);
  const panel = (start, end, checkOmission = false) => ({ from: start, through: end, paydays: Object.fromEntries(days.map((day) => [
    day, replayLane(rows, depths, fundingSchedule(rows, start, end, String(day).padStart(2, "0")), size, checkOmission, auditFills)
  ])) });
  const blocks = [];
  const year = Number(from.slice(0, 4));
  for (let i = year - year % 5; `${i}-01-01` <= through; i += 5) {
    const start = `${i}-01-01`, end = `${i + 4}-12-31`;
    blocks.push(panel(start < from ? from : start, end > through ? through : end, i >= 2025));
  }
  const stability = Object.fromEntries(LEVELS.map((level) => {
    const priced = blocks.map(({ paydays }) => days.map((day) => paydays[day].policies?.[level].versusEarliestPercent))
      .filter((edges) => edges.every(Number.isFinite));
    return [level, { comparableBlocks: priced.length, beatsEarliestOnEveryPayday: priced.filter((edges) =>
      edges.every((edge) => edge > EPS)).length }];
  }));
  return { scope: "fixed_shallow_to_deep_release_ladder_equal_monthly_principal_retro_only",
    from, through, size, levels: LEVELS, wait: WAIT, settlement: SETTLEMENT,
    full: panel(from, through), blocks, stability };
}

module.exports = { buildPullbackLadder, priorDrawdowns, firstPullbackLag, WAIT, SETTLEMENT };
