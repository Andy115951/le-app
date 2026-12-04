const assert = require("node:assert/strict");
const test = require("node:test");
const { applyChoices, applyDayWeights, chooseForLanes, fitEachPayday, lanesFor } = require("../lib/top-up-joint-payday-adaptive");

test("an arrival group uses both valuations and can keep earliest despite a winning overall mean", () => {
  assert.deepEqual(lanesFor(1, 2), [0, 1, 28, 29]);
  const returns = { earliest: Array(56).fill(0), wait: Array(56).fill(1) };
  returns.wait[28] = -0.1;
  assert.equal(chooseForLanes(returns, lanesFor(1, 9), "mean").rule, "wait");
  assert.equal(chooseForLanes(returns, lanesFor(1, 9), "weakest").rule, "earliest");
  assert.equal(chooseForLanes(returns, lanesFor(20, 28), "weakest").rule, "wait");
});

test("decisions change execution rules, not a fund's funded payday or its lane", () => {
  const rules = { earliest: Array(56).fill(0), wait: Array.from({ length: 56 }, (_, i) => i / 100) };
  const picks = [{ from: 1, to: 19, rule: "earliest" }, { from: 20, to: 28, rule: "wait" }];
  const values = applyChoices(rules, picks);
  assert.deepEqual([values[18], values[19], values[46], values[47], values[55]], [0, 0.19, 0, 0.47, 0.55]);
  assert.throws(() => applyChoices(rules, picks.slice(1)), /naturally funded day/);
});

test("the overall fixed policy ceiling is limited by the weakest nominal day", () => {
  const data = { earliest: [0, 0, 0, 0], a: [2, -1, -1, -1], b: [-1, 0, 2, 0] };
  const result = fitEachPayday(data, 2);
  assert.ok(Math.abs(result.fits[0].achievedPercent - 0.5) < 1e-12);
  assert.deepEqual(result.fits[1].weights, { earliest: 1 });
  assert.equal(result.worstUpperPercent, 0);
  assert.equal(result.pairedDaysWithPositiveCeiling, 1);
  assert.equal(result.worstEvenChoosingByFundPercent, 0);
  assert.deepEqual(applyDayWeights({ ...data, a: [4, 10, -2, 10], b: [2, 10, -4, 10] }, result.fits), [3, 0, -3, 0]);
  assert.throws(() => fitEachPayday(data, 3), /both fund values/);
});
