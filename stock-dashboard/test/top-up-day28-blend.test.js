const test = require("node:test");
const assert = require("node:assert/strict");
const { blendedWait, chooseBlend, scoreBlend } = require("../lib/top-up-day28-blend");

const mock = (intercepts) => ({ center: [0], scale: [1], intercepts, coefficients: intercepts.map(() => [0]) });

test("blend the payoff estimates before choosing a delay, not the different models' optimal dates", () => {
  const model = { daily: mock([0, 0.4, 0.3, -0.8]), monthly: mock([0, -0.8, 0.3, 0.4]) };
  assert.equal(blendedWait(model, [0], [0, 1, 3, 22], 0), 1);
  assert.equal(blendedWait(model, [0], [0, 1, 3, 22], 1), 22);
  assert.equal(blendedWait(model, [0], [0, 1, 3, 22], 0.5), 3);
  assert.equal(blendedWait(model, [0], [0, 1, 3, 22], 0.5, 0.3), 0);
});

test("an average gain cannot pass a robust calibration with a losing period", () => {
  const historical = { through: "2020-01-01", daily: mock([0, -1]), monthly: mock([0, 0.3]) };
  const sample = (from, nav) => ({ from, mark: from, receipts: [{ index: 0, x: [0] }],
    navs: [[{ nav: 1 }, { nav }], [{ nav: 1 }, { nav }]] });
  const periods = [sample("2021-01-01", 0.5), sample("2022-01-01", 2)];
  const scores = scoreBlend(periods, historical, [{ monthlyWeight: 0, margin: 0 }, { monthlyWeight: 1, margin: 0 }], [0, 1]);
  assert.equal(chooseBlend(scores, "meanPercent").monthlyWeight, 1);
  assert.equal(chooseBlend(scores, "worstPercent"), null);
  assert.throws(() => scoreBlend([sample(historical.through, 0.5)], historical,
    [{ monthlyWeight: 1, margin: 0 }], [0, 1]), /follow training/);
});
