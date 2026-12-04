const { simplex } = require("./top-up-joint-convex");
const { weakestStageMix } = require("./top-up-review-stage-mix");

const BASE = "fixed:0:0", EPS = 1e-8, VERIFY = 1e-7;
const METRICS = ["early", "full", "terminal"], BUDGETS = [0, 0.1, 0.25];
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

function solveTable(matrix, rhs, objective) {
  const scales = matrix.map((row, i) => Math.max(...row.map(Math.abs), Math.abs(rhs[i]), 1e-4));
  const scaled = matrix.map((row, i) => row.map((x) => x / scales[i]));
  const bounds = rhs.map((x, i) => x / scales[i]);
  let last;
  for (const options of [{ tolerance: 1e-9 }, { strongestPivot: true, tolerance: 1e-9 }, { tolerance: 1e-10 }]) {
    try {
      const { values, dual } = simplex(scaled, bounds, objective, options);
      const shadow = dual.map((x, i) => x / scales[i]);
      if (values.some((x) => x < -EPS || !Number.isFinite(x)) ||
          matrix.some((row, i) => sum(row.map((coeff, j) => coeff * values[j])) > rhs[i] + EPS) ||
          shadow.some((x) => x < -EPS || !Number.isFinite(x)) || objective.some((coeff, j) =>
            sum(matrix.map((row, i) => row[j] * shadow[i])) < coeff - VERIFY)) {
        throw new Error("Risk LP has an infeasible numerical solution");
      }
      return { values, dual: shadow };
    } catch (error) {
      if (!/did not converge|unbounded maximin|infeasible numerical solution/.test(error.message)) throw error;
      last = error;
    }
  }
  throw last;
}

function stress(cohorts, metric, weights, skip) {
  return weakestStageMix(cohorts.map(({ id, rounds }) => ({ id, rounds: rounds.map(({ riskLanes }) =>
    ({ lanes: riskLanes[metric] })) })), weights, skip);
}

function scoreRiskMix(cohorts, weights, skip) {
  if (!cohorts.length || cohorts.some(({ rounds }) => !rounds.length)) return null;
  const outcomes = Object.fromEntries(METRICS.map((metric) => [metric, stress(cohorts, metric, weights, skip)]));
  return { earlyImprovementPoints: outcomes.early.edgePercent, fullImprovementPoints: outcomes.full.edgePercent,
    terminalPercent: outcomes.terminal.edgePercent };
}

function solveRiskMix(cohorts, keys, lossLimit, allowSkip) {
  if (!cohorts.length || cohorts.some(({ rounds }) => !rounds.length)) return null;
  if (!Number.isFinite(lossLimit) || lossLimit < 0 || keys[0] !== BASE || new Set(keys).size !== keys.length ||
      new Set(cohorts.map(({ id }) => id)).size !== cohorts.length ||
      cohorts.some(({ rounds }) => rounds.some(({ riskLanes }) => METRICS.some((metric) =>
        !riskLanes?.[metric]?.length || riskLanes[metric].some((row) =>
          row[BASE] !== 0 || keys.some((key) => !Number.isFinite(row[key]))))))) {
    throw new Error("Risk mix needs a zero baseline and finite matched payoffs in every metric");
  }
  const byId = new Map(cohorts.map((cohort) => [cohort.id, cohort]));
  const seenKeys = new Set();
  const active = keys.filter((key) => {
    const signature = JSON.stringify(cohorts.flatMap(({ rounds }) => rounds.flatMap(({ riskLanes }) =>
      METRICS.flatMap((metric) => riskLanes[metric].map((lane) => lane[key])))));
    if (seenKeys.has(signature)) return false;
    seenKeys.add(signature);
    return true;
  }).filter((key) => key !== BASE);
  const paths = [], signatures = new Set();
  const add = (metric, { id, lanes, skip }) => {
    const signature = `${metric}:${id}:${skip}:${lanes.join(",")}`;
    if (signatures.has(signature)) throw new Error("The risk separator must add a new scenario");
    signatures.add(signature);
    paths.push({ metric, id, lanes, skip });
  };
  for (const { id, rounds } of cohorts) for (const metric of METRICS) add(metric, { id, lanes: rounds.map(() => 0), skip: -1 });
  const coeff = ({ metric, id, lanes, skip }, key) => {
    const { rounds } = byId.get(id);
    return -sum(rounds.flatMap(({ riskLanes }, i) => i === skip ? [] : [riskLanes[metric][lanes[i]][key]])) / rounds.length;
  };
  const describe = ({ id, lanes, skip }) => ({
    cohort: id, rounds: lanes.map((lane, i) => ({ episode: byId.get(id).rounds[i].episode, lane })),
    restored: skip < 0 ? null : byId.get(id).rounds[skip].episode
  });
  for (let i = 0; i < 500; i++) {
    const matrix = [[...active.map(() => 1), 0], ...paths.map((path) =>
      [...active.map((key) => coeff(path, key)), Number(path.metric === "early")])];
    const rhs = [1, ...paths.map(({ metric }) => metric === "terminal" ? lossLimit : 0)];
    const { values, dual } = solveTable(matrix, rhs, [...active.map(() => 0), 1]);
    const total = sum(values.slice(0, -1).map((x) => Math.max(0, x)));
    const proposed = values.at(-1);
    if (total > 1 + EPS || values.some((x) => x < -EPS || !Number.isFinite(x))) throw new Error("Infeasible risk weights");
    const weights = proposed <= EPS ? { [BASE]: 1 } : Object.fromEntries([
      [BASE, Math.max(0, 1 - total)], ...active.map((key, j) => [key, Math.max(0, values[j]) / Math.max(1, total)])
    ].filter(([, value]) => value > 0));
    const targets = { early: proposed <= EPS ? 0 : proposed, full: 0, terminal: -lossLimit };
    const witnesses = Object.fromEntries(METRICS.map((metric) => [metric, stress(cohorts, metric, weights, allowSkip)]));
    const violated = METRICS.filter((metric) => witnesses[metric].edgePercent < targets[metric] - EPS);
    if (violated.length) { violated.forEach((metric) => add(metric, witnesses[metric])); continue; }
    if (dual.some((x) => x < -EPS || !Number.isFinite(x))) throw new Error("Infeasible risk certificate");
    const shadow = dual.map((x) => Math.max(0, x));
    const upper = sum(rhs.map((x, j) => x * shadow[j]));
    if (sum(paths.map(({ metric }, j) => metric === "early" ? shadow[j + 1] : 0)) < 1 - VERIFY ||
        keys.some((key) => shadow[0] + sum(paths.map((path, j) => coeff(path, key) * shadow[j + 1])) < -VERIFY) ||
        Math.abs(upper - witnesses.early.edgePercent) > VERIFY) throw new Error("Risk frontier certificate does not close");
    return { weights, earlyUpperPoints: upper, achieved: scoreRiskMix(cohorts, weights, allowSkip),
      witnesses: Object.fromEntries(METRICS.map((metric) => [metric, describe(witnesses[metric])])),
      certificate: { probabilityBudget: shadow[0], supportingPaths: paths.flatMap((path, j) =>
        shadow[j + 1] > 0 ? [{ metric: path.metric, weight: shadow[j + 1], ...describe(path) }] : []) } };
  }
  throw new Error("Risk frontier did not converge to a verified optimum");
}

function auditStageRiskMix(calibration, holdouts, keys) {
  const cohorts = Object.entries(holdouts).map(([id, rows]) => ({ id, rounds: rows.filter(({ status }) => status === "matched") }));
  return BUDGETS.map((lossLimit) => ({ lossLimit, ...Object.fromEntries([false, true].map((skip) => {
    const fitted = solveRiskMix([{ id: "calibration", rounds: calibration }], keys, lossLimit, skip);
    return [skip ? "oneRoundRestored" : "noSkip", {
      fitted, frozenHoldouts: Object.fromEntries(cohorts.map((cohort) => [cohort.id,
        fitted ? scoreRiskMix([cohort], fitted.weights, skip) : null])),
      pooledHindsight: solveRiskMix(cohorts, keys, lossLimit, skip),
      withoutSingleRoundSouth: solveRiskMix(cohorts.filter(({ id }) => id !== "southern"), keys, lossLimit, skip)
    }];
  })) }));
}

module.exports = { auditStageRiskMix, scoreRiskMix, solveRiskMix };
