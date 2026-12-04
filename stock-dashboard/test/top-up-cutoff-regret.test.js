const test = require("node:test");
const assert = require("node:assert/strict");
const { solveCutoffRegret } = require("../lib/top-up-cutoff-regret");
const { scenarioEdges, worstWitness, checkWitnessPrice } = require("../lib/top-up-shared-cutoff-bound");

test("minimax regret balances gains missed and losses taken under all shared cutoff patterns", () => {
  const lane = (weight, a) => ({ weight, payoff: { earliest: 0, a } });
  const panel = { id: "synthetic", months: ["2024-01", "2024-02"],
    lanes: [[lane(2, 0.6), lane(2, -0.2)], [lane(3, -0.7), lane(2, 0.45)]] };
  const keys = ["earliest", "a"];
  for (const cancelOne of [false, true]) {
    const outcomes = [[], [0], [1], [0, 1]].flatMap((misses) =>
      (cancelOne ? [null, 0, 1] : [null]).map((cancelled) => scenarioEdges(panel, keys, misses, cancelled).a));
    const positive = Math.max(...outcomes), negative = -Math.min(...outcomes);
    const weight = positive / (positive + negative), expected = weight * negative;
    const result = solveCutoffRegret([panel], keys, cancelOne, { scenarioEdges });
    assert.ok(Math.abs(result.weights.a - weight) < 1e-8);
    assert.ok(Math.abs(result.lowerRegretPercent - expected) < 1e-8);
    assert.ok(Math.abs(result.worst.regretPercent - expected) < 1e-8);
    for (const lossLimit of [0, 0.01, 1]) {
      const cappedWeight = Math.min(weight, lossLimit / negative);
      const capped = solveCutoffRegret([panel], keys, cancelOne, { scenarioEdges, worstWitness, checkWitnessPrice, lossLimit });
      assert.ok(Math.abs((capped.weights.a ?? 0) - cappedWeight) < 1e-8);
      assert.ok(Math.abs(capped.worst.regretPercent - Math.max(positive * (1 - cappedWeight), negative * cappedWeight)) < 1e-8);
      assert.ok(capped.worstEdgeVersusEarliestPercent >= -lossLimit - 1e-8);
      assert.ok(Math.abs(capped.lowerRegretPercent - capped.worst.regretPercent) < 1e-8);
    }
  }
});
