const assert = require("node:assert/strict");
const test = require("node:test");
const { auditReviewNqBounds } = require("../lib/top-up-review-nq-bound");

const event = (date, episode, drop, fixedOne) => ({ date, episode, drop, status: "priced", edges: {
  fixedOne, oneAfterDrop: drop ? fixedOne : 0
} });

test("a veto can cancel an unfavorable wait but cannot initiate one on an earlier baseline buy", () => {
  const sample = [event("2018-12-18", "2018-10-24", true, -4),
    event("2018-12-24", "2018-10-24", false, 2),
    event("2020-03-10", "2020-02-27", true, 6)];
  const report = auditReviewNqBounds(sample);
  assert.equal(report.all.fixed2EdgeVsEarliestPercent, 2);
  assert.deepEqual(report.all.vetoOnlyIncrementVsFixed2Points, [-3, 1]);
  assert.deepEqual(report.all.anyOneDaySwitchIncrementVsFixed2Points, [-3, 1.5]);
  assert.equal(report.all.vetoCanImproveReviews, 1);
  assert.equal(report.all.switchCanImproveReviews, 2);
  assert.deepEqual(report.since2015Without2020.vetoOnlyIncrementVsFixed2Points, [0, 2]);
});

test("the only profitable planned wait leaves no room for positive veto improvement, even with perfect knowledge", () => {
  const observed = event("2025-04-07", "2025-03-10", true, 0.75);
  const pending = { date: "2026-11-20", episode: "2026-11-02", status: "awaiting_mark" };
  const result = auditReviewNqBounds([observed, pending]);
  assert.deepEqual(result.all.vetoOnlyIncrementVsFixed2Points, [-0.75, 0]);
  assert.deepEqual(result.all.anyOneDaySwitchIncrementVsFixed2Points, [-0.75, 0]);
  assert.equal(result.unresolvedReviews, 1);
  assert.equal(auditReviewNqBounds([pending]).all.vetoOnlyIncrementVsFixed2Points, null);
  assert.throws(() => auditReviewNqBounds([{ ...observed, drop: false }]), /original paired/);
});
