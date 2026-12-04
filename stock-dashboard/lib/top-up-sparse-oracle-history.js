const { priorDrawdowns } = require("./top-up-pullback-ladder");
const { matureQueuePlans } = require("./top-up-payoff-queue");
const { fillTrace } = require("./top-up-burst-study");

const DAYS = [1, 14, 28], MONTHS = 60, MARK_BUFFER = 27, EPS = 1e-8;
const GATES = [0, 10, 15, 20], WAIT_BUDGETS = [5, 10, MONTHS], SIZE = 4000;
const CHOICES = { oneDay: [0, 1], fiveDays: [0, 1, 3, 5] };
const mean = (xs) => xs.length ? xs.reduce((sum, item) => sum + item, 0) / xs.length : null;

function priceSparseOracle({ rows, deposits, depths, markIndex, choices, gate, waitBudget, thresholdPercent }) {
  const mark = rows[markIndex], indexes = deposits.map(({ index }) => index);
  if (!mark || !indexes.length || indexes.some((i, j) => !Number.isInteger(i) || i < 0 ||
      (j && i <= indexes[j - 1]) || i + Math.max(...choices) > markIndex || !Number.isFinite(depths[i])) ||
      !choices.length || choices[0] !== 0 || choices.some((lag, j) => !Number.isInteger(lag) || lag < 0 || (j && lag <= choices[j - 1])) ||
      !Number.isInteger(waitBudget) || waitBudget < 0 || !(thresholdPercent > 0)) {
    throw new Error("Need a complete funded window and all eligible release prices");
  }
  const eligible = indexes.filter((i) => depths[i] + EPS >= gate);
  const half = SIZE / 2;
  const baselineUnits = indexes.reduce((units, i) => units + SIZE / rows[i].nav, 0);
  const best = eligible.flatMap((i) => {
    const lag = choices.reduce((a, b) => rows[i + b].nav < rows[i + a].nav ? b : a);
    return lag ? [{ i, lag, gain: (half / rows[i + lag].nav - half / rows[i].nav) / baselineUnits * 100 }] : [];
  }).sort((a, b) => b.gain - a.gain || a.i - b.i);
  const selected = best.slice(0, waitBudget), edge = selected.reduce((sum, row) => sum + row.gain, 0);
  const delays = new Map(selected.map(({ i, lag }) => [i, lag]));
  const funded = new Set(indexes);
  const plan = rows.slice(indexes[0], markIndex + 1).map((row, i) => ({
    ...row, i, deposit: funded.has(i + indexes[0])
  }));
  const replay = fillTrace(plan, SIZE, { reservePercent: 50, purchaseFeeBps: 0 }, indexes.map((i) => delays.get(i) ?? 0));
  if (replay.invested !== indexes.length * SIZE || Math.abs((replay.markedFundCents / (baselineUnits * mark.nav) - 1) * 100 - edge) > EPS) {
    throw new Error("Sparse oracle must reproduce the uncapped execution trace");
  }
  let cumulative = 0;
  const reaches = selected.findIndex(({ gain }) => (cumulative += gain) + EPS >= thresholdPercent);
  return { eligibleMonths: eligible.length, perfectWaits: selected.length, oracleEdgePercent: edge,
    edgeAfterLosingBestWaitPercent: Math.max(0, edge - (selected[0]?.gain ?? 0)),
    minPerfectWaitsForThreshold: reaches < 0 ? null : reaches + 1 };
}

function summarize(windows, thresholdPercent) {
  return Object.fromEntries(Object.keys(CHOICES).map((name) => [name, Object.fromEntries(GATES.map((gate) => [gate,
    Object.fromEntries(WAIT_BUDGETS.map((budget) => {
      const lanes = windows.map(({ paydays }) => DAYS.map((day) => paydays[day][name][gate][budget]));
      const min = (rows, key) => Math.min(...rows.map((row) => row[key]));
      return [budget, { windows: lanes.length,
        meanWeakestPaydayEdgePercent: mean(lanes.map((rows) => min(rows, "oracleEdgePercent"))),
        allPaydaysReachThreshold: lanes.filter((rows) => min(rows, "oracleEdgePercent") + EPS >= thresholdPercent).length,
        allPaydaysStillReachAfterLosingBestWait: lanes.filter((rows) => min(rows, "edgeAfterLosingBestWaitPercent") + EPS >= thresholdPercent).length }];
    }))]))]));
}

function auditSparseOracleHistory({ rows, market, from, thresholdPercent }) {
  if (!rows.length || rows.some(({ nav, headroom, minOrderCents }) => !(Number.isFinite(nav) && nav > 0) ||
      headroom !== Infinity || !(Number.isInteger(minOrderCents) && minOrderCents > 0 && minOrderCents <= SIZE / 2))) {
    throw new Error("Use only the uncapped fully matched half-lot valuation model");
  }
  const indexed = rows.map((row, index) => ({ ...row, index }));
  const plans = matureQueuePlans(indexed, from, MARK_BUFFER), depths = priorDrawdowns(indexed, market);
  const windows = plans.flatMap((begin, i) => {
    const block = plans.slice(i, i + MONTHS);
    if (!begin.start.endsWith("-01-01") || block.length !== MONTHS) return [];
    const markIndex = block.at(-1).markIndex;
    const paydays = Object.fromEntries(DAYS.map((day, j) => {
      const deposits = block.map(({ deposits }) => deposits[j]);
      return [day, Object.fromEntries(Object.entries(CHOICES).map(([name, choices]) => [name,
        Object.fromEntries(GATES.map((gate) => [gate, Object.fromEntries(WAIT_BUDGETS.map((waitBudget) =>
          [waitBudget, priceSparseOracle({ rows: indexed, deposits, depths, markIndex, choices, gate, waitBudget, thresholdPercent })]))]))]))];
    }));
    return [{ from: begin.start, mark: indexed[markIndex].date, paydays }];
  });
  let lastMark = "";
  const disjoint = windows.filter((window) => {
    if (window.from <= lastMark) return false;
    lastMark = window.mark;
    return true;
  });
  return { scope: "historical_sparse_perfect_foresight_not_a_strategy", thresholdPercent, fundingMonths: MONTHS,
    waitsPerFiveYears: WAIT_BUDGETS, matureFundingMonths: plans.length, rolling: summarize(windows, thresholdPercent),
    disjoint: summarize(disjoint, thresholdPercent), disjointStarts: disjoint.map(({ from }) => from), windows };
}

module.exports = { auditSparseOracleHistory, priceSparseOracle };
