const test = require("node:test");
const assert = require("node:assert/strict");
const { auditStageMix, solveStageMix, weakestStageMix } = require("../lib/top-up-review-stage-mix");

const base = "fixed:0:0", keys = [base, "a", "b"];
const round = (episode, payoffs) => ({ episode, status: "matched",
  lanes: payoffs.map(([a, b]) => ({ [base]: 0, a, b })) });

test("shared cutoff scenarios can support a mixture even if neither pure wait wins", () => {
  const candidates = [{ id: "synthetic", rounds: [
    round("episode-a", [[3, -1], [-1, 3]]), round("episode-b", [[0, 0]])
  ] }];
  assert.equal(weakestStageMix(candidates, { a: 1 }, false).edgePercent, -0.5);
  assert.equal(weakestStageMix(candidates, { b: 1 }, false).edgePercent, -0.5);
  const fit = solveStageMix(candidates, keys, false);
  assert.deepEqual(fit.weights, { a: 0.5, b: 0.5 });
  assert.equal(fit.achievedPercent, 0.5);
  assert.equal(fit.upperPercent, 0.5);
  assert.equal(solveStageMix(candidates, keys, true).upperPercent, 0);
});

test("calibration weights stay fixed and missing cohorts cannot disappear from the pooled ceiling", () => {
  const historical = [round("earlier", [[1, -1]])];
  const testRounds = [round("later", [[-3, 2]])];
  const result = auditStageMix(historical, { index: testRounds, southern: [] }, keys);
  assert.equal(result.noSkip.fitted.weights.a, 1);
  assert.equal(result.noSkip.frozenHoldouts.index, -3);
  assert.equal(result.noSkip.frozenHoldouts.southern, null);
  assert.equal(result.noSkip.pooledHindsight, null);
  assert.equal(result.noSkip.withoutSingleRoundSouth.weights.b, 1);
});
