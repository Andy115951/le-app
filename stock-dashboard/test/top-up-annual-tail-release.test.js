const test = require("node:test");
const assert = require("node:assert/strict");
const { tailReleaseLags, compareTailRelease } = require("../lib/top-up-annual-tail-release");

const plan = Array.from({ length: 6 }, (_, i) => ({ i, date: `2026-02-0${i + 2}` }));
const at = (day, adjustedClose) => ({ date: `2026-02-0${day}`, adjustedClose });

test("Tail decisions skip a repeated close and stop on the first qualified fresh observation", () => {
  const quotes = [at(1, 100), at(1, 100), at(3, 101), at(4, 99)];
  const seen = [];
  const lags = tailReleaseLags(plan, 0, ({ i }) => {
    seen.push(i);
    return quotes[i];
  });
  assert.deepEqual(lags, { fixedOne: 1, dipOnePercent: 3, eitherOnePercent: 2 });
  assert.deepEqual(seen, [0, 1, 2, 3]);
});

test("A five-session deadline needs no quote on the fifth morning and never uses same-day closings", () => {
  assert.deepEqual(tailReleaseLags(plan, 0, ({ i }) => {
    assert.ok(i < 5);
    return at(1, 100);
  }), { fixedOne: 1, dipOnePercent: 5, eitherOnePercent: 5 });
  assert.throws(() => tailReleaseLags(plan, 0, ({ i }) => at(i === 2 ? 4 : 1, 100)), /strictly earlier/);
  assert.throws(() => tailReleaseLags(plan, 0, ({ i }) => at([1, 2, 1][i], 100)), /backward/);
});

test("Matched comparison refuses to publish an edge by dropping a failed extra-visit path", () => {
  const row = (weight, shape) => ({ weight, edge: 0.2, shape: { compatible: true },
    releases: Object.fromEntries(["fixedOne", "dipOnePercent", "eitherOnePercent"].map((name) =>
      [name, { lag: 1, edge: -0.3, shape: { compatible: shape } }])) });
  const compared = compareTailRelease([row(2, true), row(1, false)], 2);
  assert.equal(compared.fixedOne.releaseBeforeFifthPaths, 2);
  assert.equal(compared.fixedOne.matchedBudgetPaths, 1);
  assert.equal(compared.fixedOne.weightedImprovementVsFixedFivePoints, null);
  assert.equal(compared.fixedOne.worsensFixedFivePaths, 1);
});
