const test = require("node:test");
const assert = require("node:assert/strict");
const { auditRoutedMix, solveRoutedMix } = require("../lib/top-up-review-stage-routed-mix");
const { solveStageMix } = require("../lib/top-up-review-stage-mix");

const base = "fixed:0:0", keys = [base, "rule15", "rule20"];
function round(episode, stage, vectors) {
  return { episode, initialStage: stage, lanes: vectors.map(([a, b]) => ({ [base]: 0, rule15: a, rule20: b })) };
}

test("routing on a known review state captures complementary payoffs and survives one restored round", () => {
  const rounds = [round("left", 15, [[3, -3], [2, -2]]), round("right", 20, [[-3, 3], [-2, 2]])];
  const panel = [{ id: "fictional", rounds }];
  assert.equal(solveStageMix(panel, keys, false).upperPercent, 0);
  const model = solveRoutedMix(panel, keys, false);
  assert.deepEqual(model.weights, { 15: { rule15: 1 }, 20: { rule20: 1 } });
  assert.equal(model.achievedPercent, 2);
  assert.equal(model.upperPercent, 2);
  const restored = solveRoutedMix(panel, keys, true);
  assert.equal(restored.upperPercent, 1);
  assert.ok(restored.worst.restored);
  assert.ok(restored.certificate.length);
});

test("a branch without earlier observations stays at earliest even if the holdout rewards a wait", () => {
  const fit = [round("old", 15, [[2, -5]])], later = [round("new", 20, [[-10, 5]])];
  const result = auditRoutedMix(fit, { proxy: later }, keys).noSkip;
  assert.deepEqual(result.fitted.weights[20], { [base]: 1 });
  assert.equal(result.frozenHoldouts.proxy, 0);
  assert.equal(result.pooledHindsight.upperPercent, 5);
});

test("do not use a future review as an unknown third routing branch", () => {
  const panel = [{ id: "fictional", rounds: [round("mismatch", 10, [[2, 3]])] }];
  assert.throws(() => solveRoutedMix(panel, keys, false), /first-review branches/);
});
