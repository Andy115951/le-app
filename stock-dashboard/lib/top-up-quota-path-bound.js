const { solveConvexCeiling } = require("./top-up-joint-convex");

const EPS = 1e-8;
const sum = (values) => values.reduce((a, b) => a + b, 0);

function weakestQuotaPath(lanes, weights, cancelled = null) {
  const w = Object.entries(weights);
  const net = lanes.map((choices, i) => choices.map(({ weight, payoff }) => ({ weight,
    edge: i === cancelled ? 0 : sum(w.map(([key, fraction]) => fraction * payoff[key])) })));
  let ratio = 0;
  for (let step = 0; step < 100; step++) {
    const states = net.map((choices) => choices.reduce((picked, x, i) => {
      const best = choices[picked];
      return x.edge - ratio * x.weight < best.edge - ratio * best.weight ? i : picked;
    }, 0));
    const selected = states.map((state, i) => net[i][state]);
    const edgePercent = sum(selected.map(({ edge }) => edge)) / sum(selected.map(({ weight }) => weight));
    if (Math.abs(edgePercent - ratio) <= EPS / 100) return { states, cancelled, edgePercent };
    ratio = edgePercent;
  }
  throw new Error("The weakest quota path did not converge");
}

function pathEdges(panel, keys, states, cancelled) {
  const rows = states.map((state, i) => panel.lanes[i][state]);
  const denominator = sum(rows.map(({ weight }) => weight));
  return Object.fromEntries(keys.map((key) => [key,
    sum(rows.map(({ payoff }, i) => i === cancelled ? 0 : payoff[key])) / denominator]));
}

function evaluateQuotaPath(panels, weights, cancelOne) {
  let worst;
  for (const panel of panels) {
    const slots = cancelOne ? [null, ...panel.months.map((_, i) => i)] : [null];
    for (const cancelled of slots) {
      const v = weakestQuotaPath(panel.lanes, weights, cancelled);
      if (!worst || v.edgePercent < worst.edgePercent) worst = { ...v, panel };
    }
  }
  if (worst.panel.reprice && Math.abs(worst.panel.reprice(worst, weights) - worst.edgePercent) > EPS) {
    throw new Error("The quota-path witness did not reconcile to the full queue");
  }
  return worst;
}

function describeQuotaPath({ panel, states, cancelled }) {
  return { panel: panel.id, cancelled: cancelled === null ? null : panel.months[cancelled],
    states: states.map((state, i) => ({ month: panel.months[i], ...panel.states[state] })) };
}

function solveQuotaPathBound(panels, keys, cancelOne) {
  const active = [], seen = new Set();
  const add = ({ panel, states, cancelled }) => {
    const id = `${panel.id}:${states.join(",")}:${cancelled}`;
    if (seen.has(id)) throw new Error("Quota-path separation needs a new witness");
    seen.add(id);
    active.push({ panel, states, cancelled, edges: pathEdges(panel, keys, states, cancelled) });
  };
  for (const panel of panels) for (const [state] of panel.states.entries()) {
    add({ panel, states: panel.months.map(() => state), cancelled: null });
  }
  for (let iteration = 0; iteration < 500; iteration++) {
    const answer = solveConvexCeiling(Object.fromEntries(keys.map((key) => [key, active.map(({ edges }) => edges[key])])),
      { strongestPivot: true });
    const worst = evaluateQuotaPath(panels, answer.weights, cancelOne);
    if (Math.abs(answer.upperPercent - worst.edgePercent) <= EPS) {
      const certificate = answer.scenarioWeights.flatMap((weight, i) => {
        if (weight <= EPS) return [];
        const v = active[i];
        if (v.panel.reprice && keys.some((key) => Math.abs(v.panel.reprice(v, { [key]: 1 }) - v.edges[key]) > EPS)) {
          throw new Error("A quota-path supporting scenario did not reconcile to the full queue");
        }
        return [{ weight, ...describeQuotaPath(v) }];
      });
      return { weights: answer.weights, achievedPercent: worst.edgePercent, upperPercent: answer.upperPercent,
        activeScenarioCount: active.length, worst: describeQuotaPath(worst), certificate };
    }
    add(worst);
  }
  throw new Error("The quota-path bound did not converge");
}

module.exports = { weakestQuotaPath, solveQuotaPathBound, evaluateQuotaPath, describeQuotaPath };
