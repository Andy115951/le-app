const { solveConvexCeiling } = require("./top-up-joint-convex");

const EPS = 1e-8, BASE = "fixed:0:0";
const sum = (values) => values.reduce((a, b) => a + b, 0);

function weakestStageMix(cohorts, weights, allowOneSkip) {
  const entries = Object.entries(weights);
  let worst = null;
  for (const { id, rounds } of cohorts) {
    const choices = rounds.map(({ lanes }) => lanes.reduce((best, row, lane) => {
      const edge = sum(entries.map(([key, fraction]) => fraction * row[key]));
      return !best || edge < best.edge ? { lane, edge } : best;
    }, null));
    const skip = allowOneSkip ? choices.reduce((best, { edge }, i) => edge > (choices[best]?.edge ?? 0) ? i : best, -1) : -1;
    const edgePercent = sum(choices.flatMap(({ edge }, i) => i === skip ? [] : [edge])) / rounds.length;
    if (!worst || edgePercent < worst.edgePercent) worst = { id, edgePercent, skip, lanes: choices.map(({ lane }) => lane) };
  }
  return worst;
}

function scenarioEdge(cohort, key, scenario) {
  return sum(cohort.rounds.flatMap(({ lanes }, i) => i === scenario.skip ? [] : [lanes[scenario.lanes[i]][key]])) / cohort.rounds.length;
}

function fitStageSubset(matrix) {
  let last;
  for (const options of [{ tolerance: 1e-10 }, { tolerance: 1e-10, strongestPivot: true }, { tolerance: 1e-9, strongestPivot: true }]) {
    try {
      return solveConvexCeiling(matrix, options);
    } catch (error) {
      if (!/certificate does not match|weights are infeasible|did not converge|unbounded maximin/.test(error.message)) throw error;
      last = error;
    }
  }
  throw last;
}

function fitStageTable(matrix, reduced) {
  if (!reduced) return solveConvexCeiling(matrix, { tolerance: 1e-10 });
  const keys = Object.keys(matrix).filter((key) => key !== "earliest");
  const upperOf = (key, weights) => sum(matrix[key].map((edge, i) => edge * weights[i]));
  const separatingZeroLane = matrix.earliest.findIndex((_, i) => keys.every((key) => matrix[key][i] <= 0));
  if (separatingZeroLane >= 0) return { weights: { earliest: 1 }, upperPercent: 0,
    scenarioWeights: matrix.earliest.map((_, i) => Number(i === separatingZeroLane)) };
  // Grow a small policy set against the current certificate, then verify every original column.
  const initial = keys.reduce((a, b) => sum(matrix[b]) > sum(matrix[a]) ? b : a);
  const working = { earliest: matrix.earliest, [initial]: matrix[initial] };
  for (let i = 0; i < 500; i++) {
    const fit = fitStageSubset(working);
    let key, upperPercent = -Infinity;
    for (const id of keys) {
      const edge = upperOf(id, fit.scenarioWeights);
      if (edge > upperPercent) { key = id; upperPercent = edge; }
    }
    upperPercent = Math.max(0, upperPercent);
    if (upperPercent - fit.achievedPercent <= EPS / 4) return { ...fit, upperPercent };
    if (Object.hasOwn(working, key)) throw new Error("A certified reduced stage table must improve its policy set");
    working[key] = matrix[key];
  }
  throw new Error("Combined stage policy column generation did not converge");
}

function solveStageMix(cohorts, keys, allowOneSkip, { reducedTable = false } = {}) {
  if (!cohorts.length || cohorts.some(({ rounds }) => !rounds.length)) return null;
  const byId = new Map(cohorts.map((cohort) => [cohort.id, cohort]));
  if (keys[0] !== BASE || new Set(keys).size !== keys.length || byId.size !== cohorts.length ||
      cohorts.some(({ rounds }) => rounds.some(({ lanes }) => !lanes.length ||
        lanes.some((row) => row[BASE] !== 0 || keys.some((key) => !Number.isFinite(row[key])))))) {
    throw new Error("Stage mix requires matched finite scenario payoffs and a zero earliest baseline");
  }
  const describe = ({ id, skip, lanes, edgePercent }) => ({
    cohort: id, ...(edgePercent === undefined ? {} : { edgePercent }), skipped: skip < 0 ? null : byId.get(id).rounds[skip].episode,
    lanes: lanes.map((lane, i) => ({ episode: byId.get(id).rounds[i].episode, lane }))
  });
  const seen = new Set(), constraints = [];
  const add = ({ id, skip, lanes }) => {
    const signature = `${id}:${lanes.join(",")}:${skip}`;
    if (seen.has(signature)) throw new Error("Stage mix separation must add a new path");
    seen.add(signature);
    constraints.push({ id, skip, lanes });
  };
  const signatures = new Set();
  const active = keys.filter((key) => {
    const signature = JSON.stringify(cohorts.flatMap(({ rounds }) => rounds.flatMap(({ lanes }) => lanes.map((row) => row[key]))));
    if (signatures.has(signature)) return false;
    signatures.add(signature);
    return true;
  });
  if (active.length === 1) {
    return { weights: { [BASE]: 1 }, achievedPercent: 0, upperPercent: 0,
      worst: describe(weakestStageMix(cohorts, { [BASE]: 1 }, allowOneSkip)), certificate: [] };
  }
  for (const { id, rounds } of cohorts) add({ id, skip: -1, lanes: rounds.map(() => 0) });
  for (let i = 0; i < 500; i++) {
    const matrix = Object.fromEntries(active.map((key) => [key === BASE ? "earliest" : key,
      constraints.map((scenario) => scenarioEdge(byId.get(scenario.id), key, scenario))]));
    const fit = fitStageTable(matrix, reducedTable);
    const weights = Object.fromEntries(Object.entries(fit.weights).map(([key, weight]) => [key === "earliest" ? BASE : key, weight]));
    const worst = weakestStageMix(cohorts, weights, allowOneSkip);
    if (Math.abs(fit.upperPercent - worst.edgePercent) > EPS) { add(worst); continue; }
    const dualUpper = Math.max(...keys.map((key) => sum(constraints.map((scenario, j) =>
      fit.scenarioWeights[j] * scenarioEdge(byId.get(scenario.id), key, scenario)))));
    if (Math.abs(dualUpper - worst.edgePercent) > EPS) throw new Error("Full stage menu disagrees with its dual certificate");
    return { weights, achievedPercent: worst.edgePercent, upperPercent: dualUpper, activeCandidates: active.length,
      worst: describe(worst), certificate: constraints.flatMap((scenario, j) => fit.scenarioWeights[j] > 0 ?
        [{ weight: fit.scenarioWeights[j], ...describe(scenario) }] : []) };
  }
  throw new Error("Stage mix did not converge to a certified bound");
}

function auditStageMix(eligible, holdout, keys, options) {
  const cohorts = Object.entries(holdout).map(([id, rows]) => ({ id, rounds: rows.filter(({ status }) => status === "matched") }));
  const beforeSouth = cohorts.filter(({ id }) => id !== "southern");
  return Object.fromEntries([false, true].map((skip) => {
    const fitted = solveStageMix([{ id: "calibration", rounds: eligible }], keys, skip, options);
    return [skip ? "oneRoundRestored" : "noSkip", {
      fitted, frozenHoldouts: Object.fromEntries(cohorts.map((cohort) => [
        cohort.id, fitted && cohort.rounds.length ? weakestStageMix([cohort], fitted.weights, skip).edgePercent : null
      ])), pooledHindsight: solveStageMix(cohorts, keys, skip, options),
      withoutSingleRoundSouth: solveStageMix(beforeSouth, keys, skip, options)
    }];
  }));
}

module.exports = { auditStageMix, solveStageMix, weakestStageMix, fitStageSubset };
