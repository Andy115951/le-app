const test = require("node:test");
const assert = require("node:assert/strict");
const { fitVolatilityScaledWait, predictVolatilityScaledWait, chooseVolatilityScaledWait,
  waitScale } = require("../lib/top-up-volatility-scaled-wait");

test("constant volatility preserves both unscaled predictions and original labels", () => {
  const samples = Array.from({ length: 8 }, (_, i) => ({
    date: (2010 + Math.floor(i / 2)) + "-01-0" + ((i % 2) + 1), x: [i, -i, 0.4, i % 2], y: [0, i - 4]
  }));
  const before = structuredClone(samples);
  const model = fitVolatilityScaledWait(samples);
  const { direct, scaledDirect, direction, scaledDirection } = predictVolatilityScaledWait(model, [3, -3, 0.4, 0]);
  assert.deepEqual(samples, before);
  assert.deepEqual(direct, scaledDirect);
  assert.deepEqual(direction, scaledDirection);
  assert.equal(waitScale([0, 0, 0, 0]), 0.5);
  assert.throws(() => waitScale([0, 0, -1, 0]), /realized volatility/);
});

test("apply the decision margin after restoring a normalized expectation to real units", () => {
  const samples = Array.from({ length: 6 }, (_, i) => ({
    date: (2010 + Math.floor(i / 2)) + "-01-0" + ((i % 2) + 1), x: [0, 0, 1, 0], y: [0, 0.2]
  }));
  const model = fitVolatilityScaledWait(samples);
  for (const key of ["scaledDirect", "scaledDirection"]) {
    assert.equal(chooseVolatilityScaledWait(model, [0, 0, 0, 0], key, 0.15), 0);
    assert.equal(chooseVolatilityScaledWait(model, [0, 0, 2, 0], key, 0.15), 5);
  }
  assert.equal(chooseVolatilityScaledWait(model, [0, 0, 0, 0], "direct", 0.15), 5);
  assert.throws(() => chooseVolatilityScaledWait(model, [0, 0, 0, 0], "invalid", 0), /fixed five-day model/);
});
