const { prepareSouthernDealing, reserveModeledDca } = require("./qdii-southern-minimum-study");
const { replaySingleRelease } = require("./qdii-southern-entry-attribution");
const { evaluateShadowHorizon } = require("./qdii-forward-shadow");
const { simulateExtraAllocation } = require("./extra-allocation-study");
const { buildTimingSelection, POLICIES } = require("./top-up-timing-selection");

const EPS = 1e-8;
const CAP = 20000, MINIMUM = 100, FIXED_SHORT = 5;
const PERIODS = [
  { key: "pre2005", from: "1990-01-01", until: "2005-01-01" },
  { key: "2005to2014", from: "2005-01-01", until: "2015-01-01" },
  { key: "2015to2020", from: "2015-01-01", until: "2021-01-01" },
  { key: "2021on", from: "2021-01-01", until: null }
];
const edge = (a, b) => (a.valueCents / b.valueCents - 1) * 100;
const avg = (xs) => xs.length ? Number((xs.reduce((sum, x) => sum + x, 0) / xs.length).toFixed(6)) + 0 : null;

function dualReleasePlan(days, barrierPercent) {
  const anchor = days[0]?.priorClose;
  if (!Number.isFinite(anchor) || anchor <= 0 || barrierPercent !== 3 || days.length < 2) {
    throw new Error("Dual barrier needs the fixed 3 percent threshold and an earlier confirmed close");
  }
  const down = anchor * (1 - barrierPercent / 100), up = anchor * (1 + barrierPercent / 100);
  for (let i = 1; i < days.length - 1; i++) {
    const close = days[i].priorClose;
    if (!Number.isFinite(close) || close <= 0) throw new Error("Missing confirmed close in a release window");
    if (close <= down) return { index: i, reason: "dip" };
    if (close >= up) return { index: i, reason: "rise" };
  }
  return { index: days.length - 1, reason: "deadline" };
}

function selectDisjoint(rows) {
  let mark = "";
  return rows.filter((row) => {
    if (row.from <= mark) return false;
    mark = row.mark;
    return true;
  });
}

function summarize(rows) {
  const reasons = Object.fromEntries(["dip", "rise", "deadline"].map((key) => {
    const same = rows.filter(({ release }) => release.reason === key);
    return [key, { windows: same.length, meanDualVsEarliestPercent: avg(same.map(({ edges }) => edges.dual3)),
      meanDualVsDipPercent: avg(same.map(({ dualVsDipPercent }) => dualVsDipPercent)) }];
  }));
  const policies = Object.fromEntries(POLICIES.map((key) => {
    const scores = rows.map(({ edges }) => edges[key]);
    const lower = [...scores].sort((a, b) => a - b).slice(0, Math.ceil(scores.length / 10));
    return [key, { meanEdgePercent: avg(scores), meanBottomDecileEdgePercent: avg(lower),
      aboveEarliest: scores.filter((x) => x > EPS).length,
      belowEarliest: scores.filter((x) => x < -EPS).length }];
  }));
  return { windows: rows.length, equalDeploymentWindows: rows.filter(({ equalDeployment }) => equalDeployment).length,
    meanDualVsDipPercent: avg(rows.map(({ dualVsDipPercent }) => dualVsDipPercent)),
    meanDualVsFixed5Percent: avg(rows.map(({ dualVsFixed5Percent }) => dualVsFixed5Percent)), reasons, policies };
}

function replayCumulative(rows, { index, date }, last, protocol, months) {
  const end = rows[last.index + protocol.waitSessions];
  const all = reserveModeledDca(rows.slice(index, end.index + 1), protocol.ordinaryCents, CAP, MINIMUM);
  const valuation = { rows: all, endIndex: all.length - 1 };
  const plan = all.map((day, i) => ({ ...day, i, navIndex: i, headroom: day.netCapacityCents,
    deposit: day.deposit && i <= last.index - index }));
  const triggerLags = plan.flatMap((day, i) => day.deposit ?
    [dualReleasePlan(plan.slice(i, i + protocol.waitSessions + 1), protocol.dipPercent).index] : []);
  const run = (policy, delayPlan) => simulateExtraAllocation(policy, plan, valuation, { ...protocol, delayPlan,
    minOrderCents: MINIMUM, cashAnnualYieldPercent: 0 });
  const reference = run("arrival");
  const dual = run("calendarReserve", triggerLags);
  const fixed = run("calendarReserve", Array(months).fill(FIXED_SHORT));
  const original = evaluateShadowHorizon(all, protocol, months).outcomes;
  const expected = months * protocol.budgetCents;
  if ([reference, dual, fixed].some((row) => row.status !== "scored" || row.contributions !== expected) ||
      Math.abs(reference.endingValueCents - original.earliest.valueCents) > EPS * expected) {
    throw new Error("Cumulative replay must preserve the ordinary queue, earliest fills, and equal funding");
  }
  const vsEarliest = (value) => (value / reference.endingValueCents - 1) * 100;
  return { from: date, mark: end.date, fixed5: vsEarliest(fixed.endingValueCents),
    fixed22: vsEarliest(original.fixedSplit22.valueCents),
    dip3: vsEarliest(original.localDip3.valueCents), dual3: vsEarliest(dual.endingValueCents),
    equalDeployment: [dual.investedCents, fixed.investedCents, original.fixedSplit22.investedCents,
      original.localDip3.investedCents].every((amount) => amount === reference.investedCents) };
}

function cumulativeCheck(rows, deposits, protocol, months) {
  const windows = deposits.flatMap((first, j) => {
    const last = deposits[j + months - 1];
    if (!last || !rows[last.index + protocol.waitSessions]) return [];
    return [replayCumulative(rows, first, last, protocol, months)];
  });
  const summary = (sample) => ({ windows: sample.length, equalDeploymentWindows: sample.filter((row) => row.equalDeployment).length,
    meanEdgeVsEarliestPercent: Object.fromEntries(["fixed5", "dip3", "dual3"].map((key) => [key, avg(sample.map((row) => row[key]))])) });
  return { months, rolling: summary(windows), disjoint: summary(selectDisjoint(windows)),
    secondStartDisjoint: summary(selectDisjoint(windows.slice(1))) };
}

function buildDualBarrierStudy(options) {
  const { protocol, market, from, through, nav } = options;
  if (protocol?.dipPercent !== 3 || protocol.waitSessions !== 22 || protocol.reservePercent !== 50) {
    throw new Error("Use the fixed half-lot, 3 percent, and 22-session reference");
  }
  const { rows, deposits } = prepareSouthernDealing({ ...options,
    nav: nav ?? market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose })) });
  const windows = deposits.flatMap(({ index, date }) => {
    const end = rows[index + protocol.waitSessions];
    if (!end) return [];
    const days = reserveModeledDca(rows.slice(index, end.index + 1), protocol.ordinaryCents, CAP, MINIMUM);
    const result = evaluateShadowHorizon(days, protocol, 1);
    if (result.status !== "mature" || result.markDate !== end.date) throw new Error("All arms need the same valuation date");
    const { earliest, fixedSplit22, localDip3 } = result.outcomes;
    const release = dualReleasePlan(days, protocol.dipPercent);
    const fixed5 = replaySingleRelease(days, FIXED_SHORT, protocol);
    const dual3 = replaySingleRelease(days, release.index, protocol);
    const candidates = { fixed5, fixed22: fixedSplit22, dip3: localDip3, dual3 };
    return [{ from: date, mark: end.date, release: { ...release, date: days[release.index].date },
      reference: { investedCents: earliest.investedCents, valueCents: earliest.valueCents },
      edges: Object.fromEntries(POLICIES.map((key) => [key, edge(candidates[key], earliest)])),
      equalDeployment: Object.values(candidates).every((x) => x.investedCents === earliest.investedCents),
      dualVsDipPercent: edge(dual3, localDip3), dualVsFixed5Percent: edge(dual3, fixed5) }];
  });
  const summaries = (input) => ({ rolling: summarize(input), disjoint: summarize(selectDisjoint(input)),
    secondStartDisjoint: summarize(selectDisjoint(input.slice(1))) });
  return { version: "top-up-dual-barrier-v1", scope: "historical_challenger_not_for_adoption",
    valuationBasis: nav ? "southern_i_rmb_nav" : "ndx_price_index_proxy", from, through, waitSessions: protocol.waitSessions,
    barrierPercent: protocol.dipPercent, grossLimitCents: CAP, minOrderCents: MINIMUM, principalCents: protocol.budgetCents,
    ...summaries(windows), cumulative: [12, 36].map((months) => cumulativeCheck(rows, deposits, protocol, months)),
    selection: buildTimingSelection({ from, through, windows, markBlock: (lots) => {
      const first = deposits.find(({ date }) => date === lots[0].from);
      const last = deposits.find(({ date }) => date === lots.at(-1).from);
      if (deposits.indexOf(last) - deposits.indexOf(first) + 1 !== lots.length) {
        throw new Error("The in-fold funding schedule must contain consecutive monthly lots");
      }
      return replayCumulative(rows, first, last, protocol, lots.length);
    } }),
    periods: Object.fromEntries(PERIODS.map((period) => [period.key,
      summaries(windows.filter((row) => row.from >= period.from && (!period.until || row.mark < period.until)))])), windows };
}

module.exports = { dualReleasePlan, buildDualBarrierStudy };
