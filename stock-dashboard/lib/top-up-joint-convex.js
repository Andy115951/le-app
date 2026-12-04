const { buildJointRulePanel, NAMES } = require("./top-up-joint-rule-screen");
const { terminalEdges } = require("./top-up-joint-terminal");
const { summarizePaydays } = require("./top-up-joint-paydays");

const EPS = 1e-11, VERIFY = 1e-7;
const DAYS = Array.from({ length: 28 }, (_, i) => i + 1), LANES = DAYS.length * 2;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

// Origin is feasible for this bounded maximin LP; the slack basis needs no Phase I.
function simplex(matrix, rhs, objective, { tolerance = EPS, strongestPivot = false } = {}) {
  const m = rhs.length, n = objective.length, end = n + m;
  const table = matrix.map((row, i) => [...row, ...Array.from({ length: m }, (_, j) => Number(i === j)), rhs[i]]);
  table.push([...objective.map((value) => -value), ...Array(m + 1).fill(0)]);
  const basis = rhs.map((_, i) => n + i);
  for (let step = 0; step < 10000; step++) {
    // Use Bland's entering rule by default to avoid cycling in zero-margin panels.
    let enter = table[m].findIndex((value, j) => j < end && value < -tolerance);
    if (strongestPivot && enter >= 0) {
      for (let j = enter + 1; j < end; j++) if (table[m][j] < table[m][enter] - tolerance) enter = j;
    }
    if (enter < 0) {
      const values = Array(n).fill(0);
      basis.forEach((j, i) => { if (j < n) values[j] = table[i][end]; });
      return { values, dual: table[m].slice(n, end) };
    }
    let leave = -1, best = Infinity;
    for (let i = 0; i < m; i++) {
      if (table[i][enter] <= tolerance) continue;
      const ratio = table[i][end] / table[i][enter];
      if (ratio < best - tolerance || (Math.abs(ratio - best) <= tolerance && (leave < 0 || basis[i] < basis[leave]))) {
        best = ratio;
        leave = i;
      }
    }
    if (leave < 0) throw new Error("Unexpected unbounded maximin problem");
    const pivot = table[leave][enter];
    table[leave] = table[leave].map((value) => value / pivot);
    for (let i = 0; i <= m; i++) {
      if (i === leave) continue;
      const factor = table[i][enter];
      if (factor !== 0) table[i] = table[i].map((value, j) => value - factor * table[leave][j]);
    }
    basis[leave] = enter;
  }
  throw new Error("The maximin solver did not converge");
}

function weightedEdges(edges, weights) {
  return edges.earliest.map((_, lane) => sum(Object.entries(weights).map(([key, weight]) => weight * edges[key][lane])));
}

function solveConvexCeiling(edges, pivotOptions) {
  const keys = Object.keys(edges).filter((key) => key !== "earliest"), lanes = edges.earliest?.length;
  if (!keys.length || !lanes || edges.earliest.some((v) => v !== 0) || keys.some((key) => edges[key].length !== lanes ||
      edges[key].some((v) => !Number.isFinite(v)))) throw new Error("Need a zero baseline and matched finite scenario edges");
  // Nonnegative weights may spend up to 100%; remaining capital follows earliest.
  const matrix = [[...keys.map(() => 1), 0], ...edges.earliest.map((_, i) => [...keys.map((key) => -edges[key][i]), 1])];
  const { values, dual } = simplex(matrix, [1, ...edges.earliest], [...keys.map(() => 0), 1], pivotOptions);
  const fractions = values.slice(0, keys.length).map((weight) => Math.max(0, weight));
  const total = sum(fractions);
  if (total > 1 + VERIFY || values.some((n) => !Number.isFinite(n) || n < -VERIFY)) throw new Error("Primal weights are infeasible");
  const weights = { earliest: Math.max(0, 1 - total), ...Object.fromEntries(keys.map((key, i) => [key, fractions[i] / Math.max(1, total)])) };
  const worstPercent = Math.min(...weightedEdges(edges, weights));
  const laneDual = dual.slice(1).map((weight) => Math.max(0, weight));
  const dualTotal = sum(laneDual);
  if (!(Number.isFinite(dualTotal) && dualTotal > 0)) throw new Error("Missing a valid dual certificate");
  const scenarioWeights = laneDual.map((weight) => weight / dualTotal);
  // Any probability vector over the lanes bounds every mixture by its best weighted pure rule.
  const upperPercent = Math.max(0, ...keys.map((key) => sum(edges[key].map((edge, i) => edge * scenarioWeights[i]))));
  if (!(Math.abs(worstPercent - values.at(-1)) <= VERIFY && upperPercent - worstPercent <= VERIFY &&
      worstPercent - upperPercent <= VERIFY)) throw new Error("The scenario certificate does not match the feasible result");
  const selected = worstPercent <= EPS ? { earliest: 1 } : Object.fromEntries(Object.entries(weights).filter(([, weight]) => weight > 0));
  return { weights: selected, achievedPercent: Math.min(...weightedEdges(edges, selected)), upperPercent, scenarioWeights };
}

function auditJointConvex(options) {
  const { through, annual } = buildJointRulePanel({ ...options, paydays: DAYS });
  const fit = (rows) => solveConvexCeiling(Object.fromEntries(NAMES.map((key) => [key, terminalEdges(rows, () => key, LANES)])));
  const decisions = annual.flatMap((test) => {
    const train = annual.filter(({ year, mark }) => year >= test.year - 6 && year < test.year && mark < test.from).slice(-5);
    if (train.length !== 5 || train.some(({ year }, i) => year !== train[0].year + i)) return [];
    return [{ year: test.year, trainYears: train.map(({ year }) => year), trainMark: train.at(-1).mark, trained: fit(train) }];
  });
  const byYear = new Map(decisions.map((row) => [row.year, row.trained.weights]));
  const test = annual.filter(({ year }) => byYear.has(year));
  if (test.length < 5) throw new Error("Need fully settled test years for joint allocation");
  const period = (rows) => {
    const assigned = rows.map((row) => ({ ...row, rules: { blend: weightedEdges(row.rules, byYear.get(row.year)) } }));
    return { from: rows[0].from, mark: rows.at(-1).mark, months: rows.length * 12,
      assigned: summarizePaydays(terminalEdges(assigned, () => "blend", LANES)), hindsightFixedMix: fit(rows) };
  };
  return { scope: "certified_historical_maximin_mix_on_fixed_candidate_menu_not_a_forecast", through, decisions,
    full: period(test), fiveYearWindows: test.slice(0, -4).map((_, i) => period(test.slice(i, i + 5))) };
}

module.exports = { auditJointConvex, solveConvexCeiling, simplex };
