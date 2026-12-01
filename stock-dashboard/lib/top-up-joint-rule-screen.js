const { annualFundingBlocks } = require("./top-up-threshold-family");
const { pairedFundCalendars } = require("./top-up-fund-nav-transfer");
const { pairedBlockBands } = require("./top-up-paired-block-bands");
const { attachNormalizedDrop } = require("./top-up-normalized-signal");
const { priorStreaks } = require("./top-up-streak-waits");
const { anchorLag, latestPriorCloses } = require("./top-up-arrival-anchor");
const { priorVolatilityStates } = require("./top-up-volatility-waits");
const { fundingSchedule } = require("./top-up-local-reset-review");
const { SCHEDULES, stagedTrace } = require("./top-up-staged-waits");

const EPS = 1e-9, LOT = 4000, FROM = "2013-01-01", THROUGH = "2026-09-10";
const FUNDS = ["cathay", "guangfa"], PHASES = [1, 14, 28];
const NAMES = ["earliest", "fixed1", "fixed3", "fixed5", "fixed22", "afterDrop2", "afterNormalizedDrop", "shallow1",
  "pullback10", "local1Within5", "twoDownThen3", "volatility105", "dailyFiveClips"];
// Rules that only hold the same cash for a fixed number of days. They deploy the
// identical principal and never look at a signal, so a signal rule that merely
// beats "earliest" has not shown that the signal itself adds anything.
const CONTROL_RULES = ["earliest", "fixed1", "fixed3", "fixed5", "fixed22"];
const mean = (xs) => xs.length ? xs.reduce((sum, x) => sum + x, 0) / xs.length : null;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function fiveClips(rows, block, nav, includeCosts, paydays) {
  const markIndex = rows.findIndex(({ date }) => date === block.mark), matchedMonths = new Set(block.fundingMonths);
  const expected = block.earliestValues();
  const base = includeCosts ? block.executionLedgerForPolicy(() => 0) : null;
  const costs = {};
  const phaseEdges = Object.fromEntries(paydays.map((day) => {
    const arrivals = fundingSchedule(rows, block.from, block.through, String(day).padStart(2, "0"))
      .filter(({ nominal }) => matchedMonths.has(nominal.slice(0, 7))).map(({ index }) => index);
    if (arrivals.length !== block.months) throw new Error("Staged comparison lost a nominal funding month");
    const arm = stagedTrace(rows, arrivals, markIndex, LOT, SCHEDULES.daily);
    if (base) {
      const first = arrivals[0];
      const existing = new Map(base.find((row) => row.payday === day).fills.map((row) => [row.date, row.earliestCents]));
      costs[day] = pricedFills(arm.fills.map((candidateCents, i) => {
        const { date } = rows[first + i];
        return { date, candidateCents, earliestCents: existing.get(date) ?? 0 };
      }), nav);
    }
    return [day, arm.invested === block.months * LOT && expected[day] > 0 ? 100 * (arm.markValue / expected[day] - 1) : null];
  }));
  return { phaseEdges, costs };
}

function pricedFills(fills, nav) {
  return fills.filter(({ earliestCents, candidateCents }) => earliestCents || candidateCents)
    .map((row) => ({ ...row, nav: nav.get(row.date) }));
}

function panel(market, rows, includeCosts, paydays, extraActions) {
  const names = [...NAMES, ...Object.keys(extraActions)];
  const labels = attachNormalizedDrop(rows, market), streak = priorStreaks(rows, market);
  const closes = latestPriorCloses(rows, market), vols = priorVolatilityStates(rows, market);
  const nav = new Map(rows.map(({ date, nav }) => [date, nav]));
  return annualFundingBlocks({ market, rows, from: FROM, paydays }).groups.map(({ year, block }) => {
    if (block.months !== 12) throw new Error("Require every full year and aligned settlement marks");
    const actions = { earliest: () => 0, fixed1: () => 1, fixed3: () => 3, fixed5: () => 5, fixed22: () => 22,
      afterDrop2: (i) => Number(labels[i].bucket === "drop"), afterNormalizedDrop: (i) => Number(labels[i].normalizedDrop),
      local1Within5: (i) => anchorLag(closes, i, { lag: 5, dropBps: 100 }),
      twoDownThen3: (i) => streak[i] <= -2 ? 3 : 0, volatility105: (i) => [1, 0, 5][vols[i]], ...extraActions };
    const thresholds = { shallow1: 100, pullback10: 1000 };
    const values = { ...Object.fromEntries(Object.entries(actions).map(([key, action]) => [key, block.scoreArrivalPolicy(action)])),
      ...Object.fromEntries(Object.entries(thresholds).map(([key, bp]) => [key, block.price(bp)])),
      dailyFiveClips: fiveClips(rows, block, nav, includeCosts, paydays) };
    if (!names.every((key) => values[key] && paydays.every((day) => Number.isFinite(values[key].phaseEdges[day])))) {
      throw new Error("All compared rules must fully deploy equal principal at the same mark");
    }
    const base = block.earliestValues();
    const costs = !includeCosts ? null : Object.fromEntries(names.map((key) => {
      if (key === "dailyFiveClips") return [key, paydays.map((day) => values[key].costs[day])];
      const runs = Object.hasOwn(thresholds, key) ? block.executionLedger(thresholds[key]) : block.executionLedgerForPolicy(actions[key]);
      if (!runs.every(Boolean)) throw new Error("Execution costs require fully matched fills");
      return [key, runs.map(({ fills }) => pricedFills(fills, nav))];
    }));
    return { year, from: block.from, mark: block.mark, months: block.fundingMonths, earliestUnits: paydays.map((day) => base[day] / nav.get(block.mark)),
      costs, phases: Object.fromEntries(names.map((name) => [name, paydays.map((day) => values[name].phaseEdges[day])])) };
  });
}

function selectFromAnnual(rows, objective, keys = NAMES) {
  return keys.reduce((best, rule) => {
    const scores = rows[0].rules[rule].map((_, i) => mean(rows.map(({ rules }) => rules[rule][i])));
    const score = objective === "weakest" ? Math.min(...scores) : mean(scores);
    return score > best.score + EPS ? { rule, score } : best;
  }, { rule: "earliest", score: 0 });
}

// Every rule's edge is measured against "invest earliest", so a signal rule can post
// a positive edge purely because waiting helped. Subtract the best no-signal fixed
// wait in the same period before treating a rule as evidence that the signal works.
function signalOverFixedControl(annual, rules = NAMES) {
  const controls = rules.filter((key) => CONTROL_RULES.includes(key));
  const signals = rules.filter((key) => !CONTROL_RULES.includes(key));
  if (!controls.length || !signals.length) return {};
  return Object.fromEntries(signals.map((key) => {
    const excess = annual.flatMap(({ rules: period }) => period[key].map((edge, i) =>
      edge - Math.max(...controls.map((control) => period[control][i]))));
    return [key, {
      meanExcessPercent: mean(excess),
      worstExcessPercent: Math.min(...excess),
      beatsFixedEveryPeriod: excess.every((value) => value > EPS)
    }];
  }));
}

function settledAnnualTraining(annual, testYear, from) {
  const settled = annual.filter(({ year, mark }) => year >= testYear - 6 && year < testYear && mark < from).slice(-5);
  return settled.length === 5 && settled.every(({ year }, i) => year === settled[0].year + i) ? settled : [];
}

function walkPanel(annual, select = selectFromAnnual) {
  return annual.flatMap((test) => {
    const settled = settledAnnualTraining(annual, test.year, test.from);
    if (!settled.length) return [];
    return [{ year: test.year, trainedYears: settled.map(({ year }) => year), latestTrainingMark: settled.at(-1).mark,
      ...Object.fromEntries(["mean", "weakest"].map((mode) => {
        const choice = select(settled, mode);
        const testedEdges = test.rules[choice.rule];
        return [mode, { ...choice, averageEdgePercent: mean(testedEdges), worstEdgePercent: Math.min(...testedEdges) }];
      })) }];
  });
}

function buildJointRulePanel({ market, cathay, guangfa, includeCosts = false, paydays = PHASES, additionalRules }) {
  const paired = pairedFundCalendars({ reference: cathay, other: guangfa, from: FROM, through: THROUGH });
  const extraActions = additionalRules ? additionalRules(paired.calendar) : {};
  if (Object.entries(extraActions).some(([name, compute]) => NAMES.includes(name) || typeof compute !== "function")) {
    throw new Error("Additional arrival rules must be distinct named functions");
  }
  const names = [...NAMES, ...Object.keys(extraActions)];
  const [a, b] = paired.rows.map((rows) => panel(market, rows, includeCosts, paydays, extraActions));
  if (a.length < 12 || !same(a.map(({ year, mark, months }) => [year, mark, months]), b.map(({ year, mark, months }) => [year, mark, months]))) {
    throw new Error("The comparison needs a common complete annual panel");
  }
  const annual = a.map(({ year, from, mark, months, phases, earliestUnits, costs }, i) => ({ year, from, mark, months: months.length,
    earliestUnits: [...earliestUnits, ...b[i].earliestUnits],
    costs: includeCosts ? Object.fromEntries(names.map((key) => [key, [...costs[key], ...b[i].costs[key]]])) : null,
    rules: Object.fromEntries(names.map((key) => [key, [...phases[key], ...b[i].phases[key]]])) }));
  return { through: paired.calendar.at(-1), annual, paydays };
}

function auditJointRuleScreen(options) {
  const { through, annual: source } = buildJointRulePanel(options);
  const annual = source.map(({ year, from, mark, rules }) => ({ year, from, mark, rules }));
  const keys = NAMES.slice(1);
  const pairedMeans = annual.map(({ rules }) => Object.fromEntries(keys.flatMap((key) => [
    [key + ":cathay", mean(rules[key].slice(0, 3))], [key + ":guangfa", mean(rules[key].slice(3))]
  ])));
  const bands = [1, 3].map((blockYears) => ({ blockYears, ...pairedBlockBands(pairedMeans, blockYears, Object.keys(pairedMeans[0])) }));
  const historical = Object.fromEntries(keys.map((key) => [key, {
    fundMeans: FUNDS.map((fund) => mean(pairedMeans.map((row) => row[`${key}:${fund}`]))),
    winsAllSix: annual.filter(({ rules }) => rules[key].every((edge) => edge > EPS)).length
  }]));
  const transfers = walkPanel(annual);
  const transferSummary = Object.fromEntries(["mean", "weakest"].map((mode) => [mode, {
    windows: transfers.length, stayedEarliest: transfers.filter((row) => row[mode].rule === "earliest").length,
    meanEdgePercent: mean(transfers.map((row) => row[mode].averageEdgePercent)),
    winsAllSix: transfers.filter((row) => row[mode].worstEdgePercent > EPS).length
  }]));
  return { scope: "historical_common_rmb_calendar_finite_candidate_screen_not_prospective", through,
    valuations: FUNDS, phases: PHASES, historical, bands, signalOverFixed: signalOverFixedControl(annual),
    transfers, transferSummary, annual };
}

module.exports = { auditJointRuleScreen, buildJointRulePanel, selectFromAnnual, walkPanel, settledAnnualTraining,
  signalOverFixedControl, NAMES, CONTROL_RULES };
