const { weakestCutoffFee } = require("./top-up-cutoff-friction");
const { solveConvexCeiling, simplex } = require("./top-up-joint-convex");

const EPS = 1e-8;
const sum = (values) => values.reduce((a, b) => a + b, 0);
const compare = (edges, weights) => sum(Object.entries(weights).map(([key, weight]) => edges[key] * weight));

function uniqueComparators(panel, keys) {
  const seen = new Set();
  return keys.filter((key) => {
    const id = JSON.stringify(panel.lanes.flatMap((pair) => pair.map(({ payoff }) => payoff[key])));
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function worstRegret(panels, keys, weights, cancelOne) {
  let worst;
  for (const panel of panels) {
    const weighted = panel.lanes.map((pair) => pair.map(({ payoff }) => compare(payoff, weights)));
    const cancels = cancelOne ? [null, ...panel.months.map((_, i) => i)] : [null];
    for (const bestKey of uniqueComparators(panel, keys)) {
      const difference = panel.lanes.map((pair, i) => pair.map(({ weight, payoff }, offset) =>
        ({ weight, grossPayoff: weighted[i][offset] - payoff[bestKey], movedPayoff: 0 })));
      for (const cancelled of cancels) {
        const v = weakestCutoffFee(difference, 0, cancelled);
        if (!worst || v.edgePercent < worst.edgePercent) worst = { panel, bestKey, ...v };
      }
    }
  }
  return worst;
}

function regretFiniteLp(cases, keys) {
  const best = cases.map(({ edges }) => Math.max(...keys.map((key) => edges[key])));
  const losses = keys.map((key) => cases.map(({ edges }, i) => edges[key] - best[i]));
  // A common shift makes spending the full weight preferable to the artificial zero baseline.
  const shift = 1 - Math.min(0, ...losses.flat());
  const shifted = { earliest: cases.map(() => 0), ...Object.fromEntries(losses.map((values, i) =>
    [`policy${i}`, values.map((value) => value + shift)])) };
  const solution = solveConvexCeiling(shifted, { strongestPivot: true });
  if ((solution.weights.earliest ?? 0) > EPS) throw new Error("Regret weights must choose from the original policy menu");
  const actual = Object.entries(solution.weights).filter(([key]) => key !== "earliest");
  const mass = sum(actual.map(([, value]) => value));
  const weights = Object.fromEntries(actual.map(([key, weight]) => [keys[Number(key.slice(6))], weight / mass]));
  const upper = Math.max(...keys.map((key) => sum(cases.map(({ edges }, i) =>
    solution.scenarioWeights[i] * (edges[key] - best[i])))));
  if (Math.abs(upper - (solution.upperPercent - shift)) > EPS) throw new Error("Regret upper certificate must match the unshifted returns");
  return { weights, upper, scenarioWeights: solution.scenarioWeights };
}

function regretBudgetFiniteLp(cases, keys, lossLimit, { opportunity = null, pivotOptions = { tolerance: 1e-10, strongestPivot: true } } = {}) {
  const alternatives = keys.filter((key) => key !== "earliest");
  const best = opportunity ?? cases.map(({ edges }) => Math.max(...keys.map((key) => edges[key])));
  if (best.length !== cases.length || best.some((value, i) => !Number.isFinite(value) ||
    keys.some((key) => value < cases[i].edges[key] - EPS))) throw new Error("The missed opportunity comparator must bound each policy");
  const shift = Math.max(...best) + 1;
  const constraints = [[...alternatives.map(() => 1), 0],
    ...cases.map(({ edges }) => [...alternatives.map((key) => -edges[key]), 1]),
    ...cases.map(({ edges }) => [...alternatives.map((key) => -edges[key]), 0])];
  const rhs = [1, ...best.map((value) => shift - value), ...cases.map(() => lossLimit)];
  const { values, dual } = simplex(constraints, rhs, [...alternatives.map(() => 0), 1], pivotOptions);
  const positive = values.slice(0, -1).map((x) => Math.max(0, x));
  const mass = sum(positive);
  if (mass > 1 + EPS || values.some((x) => !Number.isFinite(x) || x < -EPS)) throw new Error("Infeasible regret-budget weights");
  const weights = Object.fromEntries([["earliest", Math.max(0, 1 - mass)],
    ...alternatives.map((key, i) => [key, positive[i] / Math.max(1, mass)])].filter(([, w]) => w > 0));
  const minimum = Math.min(...cases.map(({ edges }) => compare(edges, weights)));
  const guarantee = Math.min(...cases.map(({ edges }, i) => compare(edges, weights) - best[i]));
  const regretDual = dual.slice(1, 1 + cases.length).map((x) => Math.max(0, x));
  const riskDual = dual.slice(1 + cases.length).map((x) => Math.max(0, x));
  const scale = sum(regretDual);
  if (!(scale > 0 && Number.isFinite(scale))) throw new Error("Missing the regret-budget dual certificate");
  const scenarioWeights = regretDual.map((weight) => weight / scale);
  const lossWeights = riskDual.map((weight) => weight / scale);
  const bestRule = Math.max(...keys.map((key) => sum(cases.map(({ edges }, i) => edges[key] * (scenarioWeights[i] + lossWeights[i])))));
  const upper = bestRule + lossLimit * sum(lossWeights) - sum(best.map((value, i) => value * scenarioWeights[i]));
  if (minimum < -lossLimit - EPS || Math.abs(guarantee - upper) > EPS ||
      Math.abs(guarantee - (values.at(-1) - shift)) > EPS) {
    throw new Error("Risk-budget primal and dual do not reconcile");
  }
  return { weights, upper, scenarioWeights, lossWeights };
}

function describeRegret(witness, weights, keys, scenarioEdges) {
  const { panel, missed, cancelled } = witness;
  const all = scenarioEdges(panel, keys, missed, cancelled);
  const edgePercent = compare(all, weights), bestPercent = all[witness.bestKey];
  if (Math.abs(edgePercent - bestPercent - witness.edgePercent) > EPS ||
      Math.abs(bestPercent - Math.max(...Object.values(all))) > EPS) {
    throw new Error("The worst regret witness must use its best feasible comparator");
  }
  if (panel.reprice && [panel.reprice(witness, weights) - edgePercent,
    panel.reprice(witness, { [witness.bestKey]: 1 }) - bestPercent].some((v) => Math.abs(v) > EPS)) {
    throw new Error("Regret witness did not reconcile to its full queue");
  }
  return { panel: panel.id, missed: missed.map((i) => panel.months[i]),
    cancelled: cancelled === null ? null : panel.months[cancelled],
    bestKey: witness.bestKey, regretPercent: bestPercent - edgePercent, edgePercent, bestPercent };
}

function solveCutoffRegret(panels, keys, cancelOne, { scenarioEdges, worstWitness, checkWitnessPrice, lossLimit = null }) {
  const budgeted = lossLimit !== null;
  if (budgeted && (!(Number.isFinite(lossLimit) && lossLimit >= 0) || !worstWitness || !checkWitnessPrice)) {
    throw new Error("Loss budgets require a nonnegative limit and a full earliest-entry check");
  }
  const cases = [], seen = new Set();
  const keyOf = ({ panel, missed, cancelled }) => `${panel.id}:${missed.join(",")}:${cancelled}`;
  const add = ({ panel, missed, cancelled }) => {
    const id = keyOf({ panel, missed, cancelled });
    if (seen.has(id)) throw new Error("A regret witness must add a new constraint");
    seen.add(id);
    cases.push({ panel, missed, cancelled, edges: scenarioEdges(panel, keys, missed, cancelled) });
  };
  for (const panel of panels) {
    add({ panel, missed: [], cancelled: null });
    add({ panel, missed: panel.months.map((_, i) => i), cancelled: null });
  }
  for (let i = 0; i < 500; i++) {
    const solution = budgeted ? regretBudgetFiniteLp(cases, keys, lossLimit) : regretFiniteLp(cases, keys);
    const witness = worstRegret(panels, keys, solution.weights, cancelOne);
    const floor = budgeted ? worstWitness(panels, solution.weights, cancelOne) : null;
    const needsLossCut = budgeted && floor.edgePercent < -lossLimit - EPS;
    const needsRegretCut = Math.abs(witness.edgePercent - solution.upper) > EPS;
    if (!needsLossCut && !needsRegretCut) {
      if (floor) checkWitnessPrice(floor, solution.weights);
      const certificate = solution.scenarioWeights.flatMap((weight, j) => {
        const lossWeight = solution.lossWeights?.[j] ?? 0;
        if (weight <= EPS && lossWeight <= EPS) return [];
        const c = cases[j];
        if (c.panel.reprice && keys.some((key) => Math.abs(c.panel.reprice(c, { [key]: 1 }) - c.edges[key]) > EPS)) {
          throw new Error("A regret certificate scenario did not reconcile to the full queue");
        }
        return [{ weight, panel: c.panel.id, missed: c.missed.map((k) => c.panel.months[k]),
          cancelled: c.cancelled === null ? null : c.panel.months[c.cancelled], ...(budgeted ? { lossWeight } : {}) }];
      });
      return { weights: solution.weights, lowerRegretPercent: -solution.upper,
        worst: describeRegret(witness, solution.weights, keys, scenarioEdges), cases: cases.length, certificate,
        ...(budgeted ? { lossLimitPercent: lossLimit, worstEdgeVersusEarliestPercent: floor.edgePercent } : {}) };
    }
    if (needsLossCut) add(floor);
    if (needsRegretCut && (!needsLossCut || keyOf(witness) !== keyOf(floor))) add(witness);
  }
  throw new Error("The historical regret bound did not converge");
}

function summarizeCutoffPolicy(panels, keys, weights, cancelOne, { scenarioEdges, worstWitness, checkWitnessPrice }) {
  const regret = describeRegret(worstRegret(panels, keys, weights, cancelOne), weights, keys, scenarioEdges);
  const relative = worstWitness(panels, weights, cancelOne);
  checkWitnessPrice(relative, weights);
  return { regret, worstEdgeVersusEarliestPercent: relative.edgePercent };
}

function auditCutoffRegret(panels, keys, { scenarioEdges, worstWitness, checkWitnessPrice, includeRegretBudget = false }) {
  const earlier = panels.filter(({ id }) => id.startsWith("transfer:"));
  const southern = panels.filter(({ id }) => id.startsWith("southern:"));
  const solve = (sample, cancelOne) => solveCutoffRegret(sample, keys, cancelOne, { scenarioEdges });
  const describe = (sample, weights, cancelOne) => summarizeCutoffPolicy(sample, keys, weights, cancelOne,
    { scenarioEdges, worstWitness, checkWitnessPrice });
  const analyze = (cancelOne) => {
    const all = solve(panels, cancelOne), fixed = solve(earlier, cancelOne);
    const budgets = includeRegretBudget ? [0, 5, 10, 20].map((bps) => {
      const lossLimit = bps / 100;
      const options = { scenarioEdges, worstWitness, checkWitnessPrice, lossLimit };
      const fit = solveCutoffRegret(earlier, keys, cancelOne, options);
      const transferred = describe(southern, fit.weights, cancelOne);
      return { bps, hindsight: solveCutoffRegret(panels, keys, cancelOne, options),
        earlierOnly: { fit, southern: { ...transferred, respectedLimit: transferred.worstEdgeVersusEarliestPercent >= -lossLimit - EPS } } };
    }) : null;
    return { hindsight: { ...all, worstEdgeVersusEarliestPercent: describe(panels, all.weights, cancelOne).worstEdgeVersusEarliestPercent },
      earliest: describe(panels, { earliest: 1 }, cancelOne),
      earlierOnly: { fit: fixed, southern: describe(southern, fixed.weights, cancelOne),
        southernEarliest: describe(southern, { earliest: 1 }, cancelOne) }, ...(budgets ? { budgets } : {}) };
  };
  return { scope: "minimize_worst_gap_to_the_best_named_whole_policy_in_hindsight",
    allCutoffs: analyze(false), oneSharedSkip: analyze(true) };
}

module.exports = { solveCutoffRegret, auditCutoffRegret, summarizeCutoffPolicy, regretBudgetFiniteLp };
