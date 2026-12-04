const test = require("node:test");
const assert = require("node:assert/strict");
const { compareMatchedPlacement, replayPlacement } = require("../lib/qdii-southern-capacity-placebo");

test("Matching keeps the observed wait count in each exposure group and excludes unavailable comparisons", () => {
  const rows = [{ nominal: "a", gain: 6, group: "large" }, { nominal: "b", gain: -2, group: "large" },
    { nominal: "c", gain: 10, group: "small" }, { nominal: "d", gain: 20, group: "small" }];
  const matched = compareMatchedPlacement(rows, ["a"], 100, (r) => r.group);
  assert.equal(matched.gainVsBlindPoints, 4);
  assert.equal(matched.rank.plans, 2);
  assert.equal(matched.rank.tiedWeakest, 1);
  assert.deepEqual(matched.contributions, [{ nominal: "a", priorCloseDate: null, gainVsBlindPoints: 4 }]);
  const unmatched = compareMatchedPlacement(rows, ["a", "b"], 100, (r) => r.group);
  assert.equal(unmatched.gainVsBlindPoints, null);
  assert.equal(unmatched.status, "no_distinct_matched_placement");
});

test("A missed lot is not a placebo candidate and all selected placements settle before the next funding", () => {
  const protocol = { purchaseFeeBps: 0 };
  const plan = [3, 2, 2, 3, 4, 4].map((nav, i) => ({ date: "2030-01-0" + (i + 1), nav, deposit: i === 0 || i === 3,
    bucket: i === 0 ? "drop" : "other", headroom: 600, minOrderCents: 10 }));
  const report = replayPlacement(plan, 400, protocol);
  assert.equal(report.status, "replayed");
  assert.equal(report.scenarios.length, 3);
  const [timely, missedFirst, missedSecond] = report.scenarios;
  assert.deepEqual(timely.waits, [plan[0].date]);
  assert(timely.controls.sameYearAndExposure.gainVsBlindPoints > 0);
  assert.equal(timely.controls.sameCount.rank.plans, 2);
  assert.deepEqual(missedFirst.waits, []);
  assert.equal(missedFirst.controls.sameCount.gainVsBlindPoints, null);
  assert.equal(missedSecond.eligibleDates, 1);
  assert.equal(missedSecond.controls.sameCount.rank.plans, 1);
  const crossed = plan.map((day, i) => ({ ...day, headroom: i === 0 ? 300 : i < 3 ? 0 : 600 }));
  assert.equal(replayPlacement(crossed, 400, protocol).status, "insufficient_settlement_between_funded_lots");
});
