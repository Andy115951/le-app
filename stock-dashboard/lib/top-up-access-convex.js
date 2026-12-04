const { simplex } = require("./top-up-joint-convex");

const EPS = 1e-11, VERIFY = 1e-7;
const sum = (values) => values.reduce((a, b) => a + b, 0);

function solveAccessConvex(keys, scenarios) {
  return solveBudgetConvex(keys, scenarios, 2);
}

function solveBudgetConvex(keys, scenarios, count) {
  if (!keys.includes("earliest") || keys.length < 2 || !scenarios.length ||
      !Number.isSafeInteger(count) || count < 1 || count > 8 ||
      scenarios.some((pair) => pair.length !== count || pair.some((row) =>
        row.earliest !== 0 || keys.some((key) => !Number.isFinite(row[key]))))) {
    throw new Error("Each allocation budget needs matched finite payoff columns and a zero baseline");
  }
  const candidates = keys.filter((key) => key !== "earliest");
  const all = scenarios.map((_, i) => i);
  const groups = Array.from({ length: count }, (_, i) => i);
  try {
    return solveCertified(candidates, scenarios, all, true, groups);
  } catch (originalError) {
    // Nearly duplicate rows can destabilize the tableau; always check the original payoffs after retrying.
    const distinct = new Map();
    for (const i of all) {
      const shape = JSON.stringify(scenarios[i].flatMap((row) => candidates.map((key) => Math.round(row[key] * 1e11))));
      if (!distinct.has(shape)) distinct.set(shape, i);
    }
    try {
      return solveCertified(candidates, scenarios, [...distinct.values()], false, groups);
    } catch (retryError) {
      throw new Error(retryError.message, { cause: originalError });
    }
  }
}

function solveCertified(candidates, scenarios, active, strongestPivot, groups) {
  // Near-identical working columns are redundant; certify the result against every original key.
  const columns = groups.flatMap((access) => {
    const seen = new Set([JSON.stringify(scenarios.map(() => 0))]);
    return candidates.flatMap((key) => {
      const shape = JSON.stringify(scenarios.map((pair) => Math.round(pair[access][key] * 1e11)));
      if (seen.has(shape)) return [];
      seen.add(shape);
      return [{ access, key }];
    });
  });
  const budgets = groups.map((access) => [...columns.map((row) => Number(row.access === access)), 0]);
  const matrix = [...budgets, ...active.map((i) => [...columns.map(({ access, key }) => -scenarios[i][access][key]), 1])];
  const { values, dual } = simplex(matrix, [...groups.map(() => 1), ...active.map(() => 0)], [...columns.map(() => 0), 1],
    { tolerance: 1e-10, strongestPivot });
  if (values.some((n) => !Number.isFinite(n) || n < -VERIFY)) throw new Error("Invalid routed mixture primal");
  const allocated = groups.map((access) => {
    const positive = columns.flatMap((row, i) => row.access === access && values[i] > 0 ? [[row.key, values[i]]] : []);
    const mass = sum(positive.map(([, value]) => value));
    if (mass > 1 + VERIFY) throw new Error(`Access state ${access} exceeds one with ${scenarios.length} constraints: ${mass}`);
    return { earliest: Math.max(0, 1 - mass),
      ...Object.fromEntries(positive.map(([key, weight]) => [key, weight / Math.max(1, mass)])) };
  });
  const achieved = (weights) => Math.min(...scenarios.map((pair) => sum(pair.map((row, access) =>
    sum(Object.entries(weights[access]).map(([key, weight]) => row[key] * weight))))));
  const primal = achieved(allocated);
  const dualMass = sum(dual.slice(groups.length).map((weight) => Math.max(0, weight)));
  if (!(dualMass > 0 && Number.isFinite(dualMass))) throw new Error("Missing routed mixture certificate");
  const scenarioWeights = scenarios.map(() => 0);
  active.forEach((index, i) => { scenarioWeights[index] = Math.max(0, dual[i + groups.length]) / dualMass; });
  const upperPercent = sum(groups.map((access) => Math.max(0, ...candidates.map((key) => sum(
    scenarios.map((pair, i) => pair[access][key] * scenarioWeights[i]))))));
  if (Math.abs(upperPercent - primal) > VERIFY || Math.abs(primal - values.at(-1)) > VERIFY) {
    throw new Error(`The ${groups.length}-budget certificate does not reconcile (${scenarios.length} constraints): ${primal}, ${values.at(-1)}, ${upperPercent}`);
  }
  const weights = primal <= EPS ? groups.map(() => ({ earliest: 1 })) :
    allocated.map((row) => Object.fromEntries(Object.entries(row).filter(([, value]) => value > 0)));
  return { weights, scenarioWeights, upperPercent, achievedPercent: achieved(weights) };
}

module.exports = { solveAccessConvex, solveBudgetConvex };
