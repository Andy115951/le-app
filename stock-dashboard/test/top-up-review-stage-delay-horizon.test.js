const assert = require("node:assert/strict");
const { test } = require("node:test");
const { summarizeDelayHorizon } = require("../lib/top-up-review-stage-delay-horizon");

function round(episode, timely, missed, overdue = false) {
  return { episode, entries: [episode], laneBaselineUnits: [1, 1],
    lanes: [timely, missed].map(([one, two, five]) => ({
      "wait:1": one, "wait:2": two, "wait:5": five, "fifo:2": overdue ? 3 : 2,
      "oracle:1": 9, "oracle:2": 10, "oracle:5": 11
    })) };
}

test("selects a horizon only on older observations and keeps infeasible release paths visible", () => {
  const early = [
    round("2028-01-03", [0, 2, 9], [0, 1, -1]),
    round("2028-02-01", [0, 2, -1], [0, 1, -1])
  ];
  const fund = [
    round("2029-01-03", [0, -1, 1], [0, 0, 0], true),
    round("2029-02-01", [0, -1, null], [0, 0, 0])
  ];
  const report = summarizeDelayHorizon({ "pre2015/index": early, "common/fund": fund });
  assert.equal(report.trainedOnIndexOnly.timely.waitDays, 5);
  assert.equal(report.trainedOnIndexOnly.timely.fixedTransfers["common/fund"][0].status, "unsettled_rule");
  assert.equal(report.trainedOnIndexOnly.guarded.waitDays, 2);
  assert.equal(report.trainedOnIndexOnly.guarded.fixedTransfers["common/fund"][0].percent, -1);
  assert.equal(report.reports["common/fund"].results[2].releasePathsBeyondHorizon, 2);
  assert.equal(report.reports["common/fund"].results[5].cappedHindsight[2].oneRoundRestoredPercent, 5.5);
  assert.equal(report.reports["pre2015/index"].results[5].cappedHindsight, null);
});
