const assert = require("node:assert/strict");
const { test } = require("node:test");
const { receiptSignalCeiling } = require("../lib/top-up-review-stage-receipt-ceiling");

const review = (episode, a, b, both) => ({
  episode, entries: [episode, "2029-12-31"], laneBaselineUnits: [1, 1, 1, 1],
  lanes: a.map((edge, i) => ({ "0:0": 0, "50:0": edge, "0:50": b[i], "50:50": both[i] }))
});

test("an oracle must use the same assignment before it learns whether the other cutoff is missed", () => {
  const a = review("2029-01-03", [4, -2, 0, 0], [-2, 0, 4, 0], [2, -2, 4, 0]);
  const report = receiptSignalCeiling({ fund: [a] });
  assert.equal(report.assignments, 4);
  assert.equal(report.options[0].percent, 4);
  assert.equal(report.options[2].percent, 0);
  assert.equal(report.options[3].percent, 0);
  assert.equal(report.options[5].percent, 0);
});

test("the joint ceiling cannot use different signal choices for two valuations of the same orders", () => {
  const a = review("2029-01-03", [4, 4, 0, 0], [-3, 0, -3, 0], [1, 4, -3, 0]);
  const b = review(a.episode, [-3, -3, 0, 0], [4, 0, 4, 0], [1, -3, 4, 0]);
  const result = receiptSignalCeiling({ a: [a], b: [b] });
  assert.equal(result.options[0].percent, 1);
  assert.deepEqual(result.options[0].roundsWithWait, [{ episode: a.episode, rule: "50:50" }]);
  assert.throws(() => receiptSignalCeiling({ a: [a], b: [{ ...b, entries: ["2029-01-05", "2029-12-31"] }] }),
    /identical review dates/);
});
