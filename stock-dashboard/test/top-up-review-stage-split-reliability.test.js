const assert = require("node:assert/strict");
const { test } = require("node:test");
const { auditSplitReliability } = require("../lib/top-up-review-stage-split-reliability");

const row = (edges, units = edges.map(() => 1)) => ({
  lanes: edges.map((split) => ({ split })), laneBaselineUnits: units
});

test("positive probability regions need not be monotone and a single round cannot survive reversion", () => {
  const { independent, synchronizedWithinRound } = auditSplitReliability([row([0.1875, -0.3125, -0.3125, 0.1875])], "split");
  assert.deepEqual(independent.positive.intervals, [
    { fromPercent: 0, throughPercent: 25, includesFrom: true, includesThrough: false },
    { fromPercent: 75, throughPercent: 100, includesFrom: false, includesThrough: true }
  ]);
  assert.deepEqual(synchronizedWithinRound.positive.intervals, [
    { fromPercent: 0, throughPercent: 100, includesFrom: true, includesThrough: true }
  ]);
  assert.deepEqual(independent.positiveAfterOneRoundRestored.intervals, []);
  assert.equal(independent.scenarios[50].percent, -0.0625);
});

test("probability break-even weights by earliest units; an unsettled mixed lane is not zero", () => {
  const exact = auditSplitReliability([row([1, -1], [1, 3])], "split");
  assert.equal(exact.independent.positive.intervals[0].throughPercent, 25);
  assert.equal(exact.independent.scenarios[25].percent, 0);
  const missing = auditSplitReliability([row([1, null, -1, 0])], "split");
  assert.equal(missing.independent.positive.status, "unsettled_interior");
  assert.equal(missing.independent.scenarios[0].percent, 1);
  assert.equal(missing.independent.scenarios[5].status, "unsettled_rule");
  assert.equal(missing.synchronizedWithinRound.scenarios[5].status, "matched");
  assert.deepEqual(auditSplitReliability([], "split").independent.positive, { status: "no_rounds", intervals: [] });
});
