const test = require("node:test");
const assert = require("node:assert/strict");
const { weakestQuotaPath, solveQuotaPathBound } = require("../lib/top-up-quota-path-bound");
const { solveConvexCeiling } = require("../lib/top-up-joint-convex");

test("a monthly quota/access-path certificate matches exhaustive states and optional cancellation", () => {
  const lane = (weight, a, b) => ({ weight, payoff: { earliest: 0, a, b } });
  const states = [20000, 40000, 100000].flatMap((grossCents) => [0, 1].map((access) => ({ grossCents, access })));
  const panel = { id: "synthetic", states, months: ["2024-01", "2024-02"],
    lanes: [states.map((_, i) => lane(2 + i % 2, 0.4 - i * 0.1, i * 0.07)),
      states.map((_, i) => lane(2 + i % 2, i * 0.09, 0.5 - i * 0.11))] };
  const cases = (cancelOne) => panel.lanes[0].flatMap((a) => panel.lanes[1].flatMap((b) => {
    const weight = a.weight + b.weight;
    return (cancelOne ? [null, 0, 1] : [null]).map((cancelled) =>
      Object.fromEntries(Object.keys(a.payoff).map((key) => [key,
        ((cancelled === 0 ? 0 : a.payoff[key]) + (cancelled === 1 ? 0 : b.payoff[key])) / weight])));
  }));
  const weights = { earliest: 0.15, a: 0.6, b: 0.25 };
  const score = (row, mix) => Object.entries(mix).reduce((sum, [key, coeff]) => sum + row[key] * coeff, 0);
  assert.ok(Math.abs(weakestQuotaPath(panel.lanes, weights).edgePercent -
    Math.min(...cases(false).map((row) => score(row, weights)))) < 1e-8);
  for (const cancelOne of [false, true]) {
    const keys = Object.keys(weights), paths = cases(cancelOne);
    const oracle = solveConvexCeiling(Object.fromEntries(keys.map((key) => [key, paths.map((row) => row[key])])));
    const result = solveQuotaPathBound([panel], keys, cancelOne);
    assert.ok(Math.abs(result.upperPercent - oracle.upperPercent) < 1e-8);
    assert.ok(Math.abs(result.achievedPercent - Math.min(...paths.map((row) => score(row, result.weights)))) < 1e-8);
    assert.equal(result.worst.states.length, 2);
  }
});
