const test = require("node:test");
const assert = require("node:assert/strict");
const { fitHuberPayoffs } = require("../lib/top-up-huber-payoff");
const { fitPayoffs, chooseWait } = require("../lib/top-up-entry-payoff");

test("an extreme realized gain is bounded by the training-derived residual loss, not deleted", () => {
  const samples = Array.from({ length: 12 }, (_, i) => ({
    date: `${2013 + Math.floor(i / 4)}-0${i % 4 + 1}-01`, x: [0], y: [0, i === 11 ? 120 : 0]
  }));
  const menu = [0, 1];
  const control = fitPayoffs(samples, menu);
  const robust = fitHuberPayoffs(samples, menu);
  assert.equal(robust.trainingLots, control.trainingLots);
  assert.equal(control.intercepts[1], 10);
  assert.ok(robust.intercepts[1] > 0 && robust.intercepts[1] < 0.01);
  assert.equal(robust.huber[1].reducedWeightSamples, 1);
  assert.equal(chooseWait(control, [0], 0.1, false, menu), 1);
  assert.equal(chooseWait(robust, [0], 0.1, false, menu), 0);
});

test("when all residuals are inside the Huber quadratic region the original ridge is preserved", () => {
  const samples = Array.from({ length: 9 }, (_, i) => ({
    date: `${2015 + Math.floor(i / 3)}-0${i % 3 + 1}-01`, x: [i - 4], y: [0, 0.2 + i / 10000]
  }));
  const lags = [0, 5], regular = fitPayoffs(samples, lags), robust = fitHuberPayoffs(samples, lags);
  assert.deepEqual(robust.trainingYears, regular.trainingYears);
  assert.equal(robust.huber[1].reducedWeightSamples, 0);
  assert.ok(Math.abs(robust.intercepts[1] - regular.intercepts[1]) < 1e-9);
  assert.ok(Math.abs(robust.coefficients[1][0] - regular.coefficients[1][0]) < 1e-9);
});
