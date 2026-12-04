const { exactMissBudget } = require("./top-up-review-stage-cutoff-reliability");
const { bestDelayedFills } = require("./top-up-review-stage-delay-bound");
const { costExposure, netEdge } = require("./top-up-joint-friction");
const { isDate } = require("./drawdown-vxn-study");
const { auditSplitReliability } = require("./top-up-review-stage-split-reliability");

const DAY = 86400000;
const names = ["price", "grossUsd", "grossCny"];

function prepareOracleBasis(gross, rates) {
  const valid = (rows, field) => Array.isArray(rows) && rows.length && rows.every((row, i) =>
    isDate(row?.date) && Number.isFinite(row[field]) && row[field] > 0 && (!i || row.date > rows[i - 1].date));
  if (!valid(gross, "adjustedClose") || !valid(rates, "cnyPerUsd")) {
    throw new Error("Oracle basis needs strictly ordered positive total-return and FX marks");
  }
  const byDate = new Map();
  let index = -1;
  for (const { date, adjustedClose: grossUsd } of gross) {
    while (rates[index + 1]?.date <= date) index++;
    const rate = rates[index];
    const age = rate ? (Date.parse(date) - Date.parse(rate.date)) / DAY : Infinity;
    if (age <= 4) byDate.set(date, { grossUsd, grossCny: grossUsd * rate.cnyPerUsd });
  }
  return byDate;
}

function revalueOracleLane(span, baseline, split, premiumBps, byDate, priceOracle) {
  if (span.some(({ date }) => !byDate.has(date))) return null;
  return Object.fromEntries(names.map((name) => {
    const rows = name === "price" ? span : span.map((row) => ({ ...row, nav: byDate.get(row.date)[name] }));
    const { earliestUnits, candidateUnits, movedUnits } = costExposure(rows.map(({ date, nav }, i) =>
      ({ date, nav, earliestCents: baseline[i], candidateCents: split.amounts[i] })));
    const splitEdge = split.invested === baseline.reduce((a, b) => a + b, 0)
      ? netEdge(100 * (candidateUnits / earliestUnits - 1), movedUnits / earliestUnits, 0, premiumBps, 0) : null;
    const oracle = name === "price" ? priceOracle : bestDelayedFills(rows, baseline, 1, premiumBps).edgePercent;
    return [name, { earliestUnits, split: splitEdge, oracle }];
  }));
}

function summarizeOracleBasis(rounds) {
  const matched = rounds.filter(({ scored }) => scored.every(({ basis }) => basis));
  return { matchedEpisodes: matched.map(({ episode }) => episode),
    missingMarkEpisodes: rounds.filter((row) => !matched.includes(row)).map(({ episode }) => episode),
    valuations: Object.fromEntries(names.map((name) => {
      const cases = matched.map(({ episode, entries, scored }) => ({ episode, entries,
        lanes: scored.map(({ basis }) => basis[name]), laneBaselineUnits: scored.map(({ basis }) => basis[name].earliestUnits) }));
      return [name, { ...Object.fromEntries(["split", "oracle"].map((kind) => [kind,
        Object.fromEntries([0, 1, 2].map((n) => [n, exactMissBudget(cases, kind, n)]))])),
      splitReliability: auditSplitReliability(cases, "split") }];
    })) };
}

module.exports = { prepareOracleBasis, revalueOracleLane, summarizeOracleBasis };
