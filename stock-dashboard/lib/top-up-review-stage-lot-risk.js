const { stageFillWindows } = require("./top-up-review-stage-fill-signal");
const { markFundedRound } = require("./top-up-review-stage-risk");
const { weakestWeighted } = require("./top-up-review-stage-unit-weight");

const LIMITS = [0, 0.05, 0.10, 0.25], BASE = "earliest", EPS = 1e-8;
const sum = (values) => values.reduce((total, value) => total + value, 0);

function riskRows(rows, cases, rules, lot, protocol, premiumBps) {
  const indices = new Map(rows.map(({ date }, i) => [date, i]));
  return cases.flatMap((row) => {
    if (row.status !== "matched" || !row.fillSignalPaths?.every(Boolean)) return [];
    const reviews = row.entries.map((date, i) => ({ index: indices.get(date), level: row.stages[i] }));
    return [stageFillWindows(rows, reviews, indices.get(row.mark), lot, protocol)
      .map(({ span, baseline, receiptIndices }, i) => {
        const path = row.fillSignalPaths[i];
        if (path.earliest.amounts.join() !== baseline.join()) throw new Error("Risk must use the original earliest fills");
        const arrivals = receiptIndices.map((index) => ({ index }));
        const trace = (amounts) => markFundedRound(span, arrivals, lot, protocol.purchaseFeeBps, amounts, baseline, premiumBps);
        const ref = trace(baseline);
        const weight = ref.value / span.at(-1).nav;
        return Object.fromEntries([BASE, ...rules].map((rule) => {
          const result = path[rule];
          if (result.unsettledCents || !Number.isFinite(result.edgePercent)) return [rule, null];
          const evaluated = rule === BASE ? ref : trace(result.amounts);
          const edge = 100 * (evaluated.value / ref.value - 1);
          if (Math.abs(edge - result.edgePercent) > EPS) throw new Error("Risk trace must reproduce the original net share difference");
          return [rule, { edge, weight, early: evaluated.earlyWorst - ref.earlyWorst, full: evaluated.fullWorst - ref.fullWorst }];
        }));
      })];
  });
}

function scoreLotRisk(rows, id, restore) {
  if (!rows.length) return null;
  const paths = rows.map((lanes) => lanes.map((lane) => lane[id]));
  if (paths.some((path) => path.some((result) => !result))) return { status: "unsettled_rule" };
  const measure = (metric) => {
    const values = paths.map((path) => Math.min(...path.map((lane) => lane[metric])));
    return (sum(values) - (restore ? Math.max(0, ...values) : 0)) / values.length;
  };
  return { status: "matched", terminalPercent: weakestWeighted(paths, restore),
    earlyLossImprovementPoints: measure("early"), fullLossImprovementPoints: measure("full") };
}

function chooseLotRisk(valuations, keys, limit, restore) {
  let best = { id: BASE, terminalPercent: 0, earlyLossImprovementPoints: 0, fullLossImprovementPoints: 0 };
  if (!valuations.length || valuations.some((rows) => !rows.length)) return null;
  for (const id of keys) {
    const scores = valuations.map((rows) => scoreLotRisk(rows, id, restore));
    if (scores.some(({ status }) => status !== "matched")) continue;
    const terminalPercent = Math.min(...scores.map((score) => score.terminalPercent));
    const earlyLossImprovementPoints = Math.min(...scores.map((score) => score.earlyLossImprovementPoints));
    const fullLossImprovementPoints = Math.min(...scores.map((score) => score.fullLossImprovementPoints));
    if (terminalPercent < -limit - EPS || fullLossImprovementPoints < -EPS) continue;
    if (earlyLossImprovementPoints > best.earlyLossImprovementPoints + EPS ||
        (earlyLossImprovementPoints > EPS && Math.abs(earlyLossImprovementPoints - best.earlyLossImprovementPoints) <= EPS &&
          terminalPercent > best.terminalPercent + EPS)) {
      best = { id, terminalPercent, earlyLossImprovementPoints, fullLossImprovementPoints };
    }
  }
  return best;
}

function auditLotRisk(training, later, keys, lot, protocol, premiumBps) {
  const price = ({ rows, cases }) => riskRows(rows, cases, keys, lot, protocol, premiumBps);
  const older = price(training);
  const valuations = Object.fromEntries(Object.entries(later).map(([id, input]) => [id, price(input)]));
  return { trainingRounds: older.length,
    matchedRounds: Object.fromEntries(Object.entries(valuations).map(([id, rows]) => [id, rows.length])),
    limits: Object.fromEntries(LIMITS.map((limit) => [limit, Object.fromEntries([false, true].map((restore) => {
      const pick = chooseLotRisk([older], keys, limit, restore);
      const freeze = (stress) => Object.fromEntries(Object.entries(valuations).map(([name, rows]) =>
        [name, pick ? scoreLotRisk(rows, pick.id, stress) : null]));
      return [restore ? "oneRoundRestored" : "normal", { pick, frozen: freeze(restore),
        ...(!restore ? { frozenWithReversion: freeze(true) } : {}),
        hindsight: chooseLotRisk(Object.values(valuations), keys, limit, restore) }];
    }))])) };
}

module.exports = { auditLotRisk, scoreLotRisk, chooseLotRisk };
