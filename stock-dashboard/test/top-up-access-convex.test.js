const assert = require("node:assert/strict");
const test = require("node:test");
const { solveAccessConvex, solveBudgetConvex } = require("../lib/top-up-access-convex");

test("almost repeated constraints cannot weaken the reconstructed two-budget certificate", () => {
  const row = (a, b) => ({ earliest: 0, a, b });
  const base = [[row(2, -4), row(-1, 0)], [row(-1, 0), row(2, -4)]];
  const scenarios = [...base, ...Array.from({ length: 120 }, (_, i) => {
    const delta = Number.EPSILON * (i % 9);
    return i % 2 ? [row(2 - delta, -4), row(-1 - delta, 0)] : [row(-1 - delta, 0), row(2 - delta, -4)];
  })];
  const { weights, achievedPercent, upperPercent, scenarioWeights } = solveAccessConvex(["earliest", "a", "b"], scenarios);
  assert.ok(Math.abs(achievedPercent - 1) < 1e-8 && Math.abs(upperPercent - 1) < 1e-8);
  assert.ok(scenarioWeights.every((value) => value >= 0));
  assert.ok(Math.abs(scenarioWeights.reduce((sum, value) => sum + value, 0) - 1) < 1e-8);
  for (const pair of scenarios) {
    const payoff = pair.reduce((total, arm, i) => total + (weights[i].a ?? 0) * arm.a + (weights[i].b ?? 0) * arm.b, 0);
    assert.ok(payoff >= achievedPercent - 1e-8);
  }
});

test("four routed allocation budgets independently conserve mass and certify the weakest lane", () => {
  const lanes = Array.from({ length: 4 }, (_, i) => Array.from({ length: 4 }, (__, j) =>
    ({ earliest: 0, later: i === j ? 2 : 0 })));
  const result = solveBudgetConvex(["earliest", "later"], lanes, 4);
  assert.deepEqual(result.weights, Array.from({ length: 4 }, () => ({ later: 1 })));
  assert.equal(result.achievedPercent, 2);
  assert.equal(result.upperPercent, 2);
});
