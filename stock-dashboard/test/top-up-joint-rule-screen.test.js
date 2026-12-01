const assert = require("node:assert/strict");
const test = require("node:test");
const { NAMES, selectFromAnnual, signalOverFixedControl, walkPanel } = require("../lib/top-up-joint-rule-screen");

test("a positive pooled average does not guarantee a positive weakest fund and payday", () => {
  const period = { rules: { earliest: [0, 0], fragile: [3, -1], robust: [0.5, 0.5] } };
  const keys = Object.keys(period.rules);
  assert.deepEqual(selectFromAnnual([period], "mean", keys), { rule: "fragile", score: 1 });
  assert.deepEqual(selectFromAnnual([period], "weakest", keys), { rule: "robust", score: 0.5 });
  assert.deepEqual(selectFromAnnual([period], "weakest", ["earliest", "fragile"]), { rule: "earliest", score: 0 });
});

test("the chronological selector excludes the previous year's unsettled lots and does not refit on the test", () => {
  const annual = Array.from({ length: 7 }, (_, i) => {
    const year = 2030 + i;
    const ruleScore = (key) => key === "fixed1" ? 1 : 0;
    return { year, from: `${year}-01-01`, mark: `${year + 1}-02-01`,
      rules: Object.fromEntries(NAMES.map((key) => [key, Array(6).fill(i < 5 ? ruleScore(key) : key === "fixed1" ? -2 : 0)])) };
  });
  const [one] = walkPanel(annual);
  assert.deepEqual(one.trainedYears, [2030, 2031, 2032, 2033, 2034]);
  assert.equal(one.year, 2036);
  assert.equal(one.mean.rule, "fixed1");
  assert.equal(one.mean.averageEdgePercent, -2);
  assert.equal(walkPanel(annual.filter(({ year }) => year !== 2033)).length, 0);
});

test("a signal rule only counts if it beats the best fixed wait, not just earliest", () => {
  const annual = [{ rules: {
    earliest: [0, 0], fixed1: [1, 1], fixed3: [5, 5], fixed5: [2, 2], fixed22: [0, 0],
    afterDrop2: [3, 3], pullback10: [7, 7]
  } }];
  const keys = Object.keys(annual[0].rules);
  const result = signalOverFixedControl(annual, keys);

  // Beats earliest and fixed1, but a plain three-day wait did better: no signal value.
  assert.equal(result.afterDrop2.meanExcessPercent, -2);
  assert.equal(result.afterDrop2.beatsFixedEveryPeriod, false);

  // Beats the strongest control (fixed3 = 5), so the signal itself adds 2 points.
  assert.equal(result.pullback10.meanExcessPercent, 2);
  assert.equal(result.pullback10.beatsFixedEveryPeriod, true);
  assert.equal(Object.keys(result).some((key) => key === "fixed3"), false);
});

