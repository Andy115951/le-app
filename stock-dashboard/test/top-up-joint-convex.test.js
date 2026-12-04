const assert = require("node:assert/strict");
const test = require("node:test");
const { solveConvexCeiling } = require("../lib/top-up-joint-convex");
const { fitMaximinMix } = require("../lib/top-up-joint-mix");

test("a certified three-rule optimum can exceed every two-rule mix", () => {
  const edges = { earliest: [0, 0, 0], a: [3, -1, -1], b: [-1, 3, -1], c: [-1, -1, 3] };
  const report = solveConvexCeiling(edges);
  assert.equal(fitMaximinMix(edges, Object.keys(edges)).continuousPairCeiling.weakestPercent, 0);
  assert.ok(Math.abs(report.achievedPercent - 1 / 3) < 1e-12);
  assert.ok(Math.abs(report.upperPercent - report.achievedPercent) < 1e-12);
  for (const key of ["a", "b", "c"]) assert.ok(Math.abs(report.weights[key] - 1 / 3) < 1e-12);
});

test("the scenario certificate can prove earliest is maximin even when some returns are positive", () => {
  const edges = { earliest: [0, 0, 0], a: [2, -1, -1], b: [-1, 2, -1], c: [0, 2, -0.2] };
  const result = solveConvexCeiling(edges);
  assert.deepEqual(result.weights, { earliest: 1 });
  assert.equal(result.achievedPercent, 0);
  assert.ok(result.upperPercent < 1e-12);
  assert.ok(result.scenarioWeights.every((x) => x >= 0));
  assert.ok(Math.abs(result.scenarioWeights.reduce((a, b) => a + b) - 1) < 1e-12);
  assert.throws(() => solveConvexCeiling({ earliest: [0, 0], a: [1] }), /matched finite scenario edges/);
});
