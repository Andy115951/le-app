const assert = require("node:assert/strict");
const { test } = require("node:test");
const { alignReviewSignals } = require("../lib/top-up-review-entry");
const { monthlyExecutionSignals } = require("../lib/top-up-review-stage-announced-headroom");

test("monthly execution checks use the first modeled date, omit overlap and leave unborn windows unscored", () => {
  const rows = [
    ["2028-01-03", true], ["2028-01-04", false], ["2028-01-05", false],
    ["2028-02-02", true], ["2028-02-05", false], ["2028-03-02", true],
    ["2028-03-03", false], ["2028-04-04", true], ["2028-04-05", false],
    ["2028-04-06", false], ["2028-05-02", true], ["2028-05-03", false]
  ].map(([date, deposit]) => ({ date, deposit }));
  const signals = monthlyExecutionSignals(rows, 2);
  assert.deepEqual(signals.map(({ date, episode }) => [date, episode]), [
    ["2028-01-31", "2028-02-01"], ["2028-03-31", "2028-04-01"]
  ]);
  const starts = alignReviewSignals(rows, signals);
  assert.deepEqual(starts.map(({ date }) => date), ["2028-02-02", "2028-04-04"]);
  assert.ok(starts[0].index + 2 < starts[1].index);
});
