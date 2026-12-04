const { vxnRankMap } = require("./top-up-vxn-five-day");
const { HEADROOM_ERA_MENU } = require("./top-up-review-stage-headroom-eras");
const { scorePolicy } = require("./top-up-review-stage-fill-signal");

const LAGS = [1, 0], RANK_THRESHOLD = 90;
const VXN_GATES = HEADROOM_ERA_MENU.filter(({ id }) => id !== "earliest").flatMap((rule) =>
  ["high", "other"].map((vxnGate) => ({ ...rule, id: `${rule.id}:${vxnGate}`, parent: rule.id, vxnGate, rankThreshold: RANK_THRESHOLD })));
const VXN_MENU = [...HEADROOM_ERA_MENU, ...VXN_GATES.flatMap((rule) =>
  LAGS.map((vxnLag) => ({ ...rule, id: `${rule.id}:${vxnLag}`, vxnLag })))];

function withVxnRanks(rows, market, observations) {
  const index = market.findIndex(({ date }) => date >= "2005-01-01");
  const from = market[index]?.date;
  const through = rows.at(-1)?.date;
  if (index < 506 || !through || through < from) return rows;
  const eligible = rows.filter(({ date, priorCloseDate }) => date >= from && priorCloseDate >= from);
  const nonSessionDates = ["2003-08-24", "2021-04-02", "2021-12-24"];
  const byDate = vxnRankMap(eligible, market, { observations, nonSessionDates }, from, through);
  return rows.map((row) => {
    const ranks = byDate.get(row.date);
    return ranks ? { ...row, vxnRanks: { 1: ranks[0], 0: ranks[1] } } : row;
  });
}

function summarizeGatedContrast(rounds, id, ungated) {
  const outcomes = rounds.map(({ fillSignalPaths }) => {
    if (fillSignalPaths.some((path) => path[id].unsettledCents || path[ungated].unsettledCents)) return null;
    return Math.min(...fillSignalPaths.map((path) => path[id].edgePercent - path[ungated].edgePercent));
  });
  if (!outcomes.length || outcomes.some((value) => value === null)) return null;
  const total = outcomes.reduce((a, b) => a + b, 0);
  return { meanPercent: total / outcomes.length,
    withBestRoundRevertedPercent: (total - Math.max(0, ...outcomes)) / outcomes.length };
}

function auditFillVxn(training, holdouts) {
  const panel = (rows) => {
    const priced = rows.filter(({ fillSignalPaths }) => fillSignalPaths?.length && fillSignalPaths.every(Boolean));
    const paired = priced.filter(({ fillSignalPaths }) => fillSignalPaths.every((path) =>
      VXN_MENU.every(({ id }) => !path[id].missingVxnDays)));
    return { matchedRounds: paired.length, excludedCoverage: priced.length - paired.length,
      unsettledBaselineRounds: rows.length - priced.length,
      parents: Object.fromEntries(HEADROOM_ERA_MENU.map(({ id }) => [id, scorePolicy(paired, id)])),
      gates: Object.fromEntries(VXN_GATES.map(({ id, parent }) => [id, { parent,
        byLag: Object.fromEntries(LAGS.map((lag) => [lag, {
          score: scorePolicy(paired, `${id}:${lag}`),
          weakestPairedVsUngated: summarizeGatedContrast(paired, `${id}:${lag}`, parent)
        }])) }])) };
  };
  return { scope: "fixed_vxn_percentile_gate_on_guarded_queued_fills_historical_not_prospective",
    lookbackSessions: 504, thresholdPercentile: RANK_THRESHOLD, extraPublicationLags: LAGS,
    earlier: panel(training),
    later: Object.fromEntries(Object.entries(holdouts).map(([name, rows]) => [name, panel(rows)])) };
}

module.exports = { withVxnRanks, auditFillVxn, summarizeGatedContrast, VXN_MENU };
