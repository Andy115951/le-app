const test = require("node:test");
const assert = require("node:assert/strict");
const { roundReviewLags, priceRoundReviewLags, summarizeRoundReviewLags } = require("../lib/top-up-review-round-lags");

const reviews = [{ level: 15, index: 0 }, { level: 20, index: 2 }];

test("only an arrived deeper review can shorten an outstanding shallow wait", () => {
  assert.deepEqual(roundReviewLags(reviews, [true, true], "dropFive"), [5, 5]);
  assert.deepEqual(roundReviewLags(reviews, [true, true], "releasePrior"), [2, 5]);
  assert.deepEqual(roundReviewLags(reviews, [true, true], "releaseAndBuyDeeper"), [2, 0]);
  assert.deepEqual(roundReviewLags([{ level: 20, index: 2 }], [true], "releasePrior"), [5]);
  assert.deepEqual(roundReviewLags([{ level: 15, index: 0 }, { level: 20, index: 6 }], [true, true], "releasePrior"), [5, 5]);
});

test("full shared queue retains both lots and brackets each fixed rule by all feasible lags", () => {
  const navs = [100, 100, 50, 90, 100, 120, 125, 130, 140];
  const rows = navs.map((nav, i) => ({ date: `2024-01-0${i + 1}`, nav, headroom: 10000, minOrderCents: 100,
    bucket: i === 0 ? "drop" : "neither" }));
  const result = priceRoundReviewLags(rows, reviews, { reservePercent: 50, purchaseFeeBps: 0 }, 10000, 8);
  assert.equal(result.status, "matched");
  assert.equal(result.choicesPriced, 36);
  assert.ok(result.paths.releasePrior.changedFromDropFive);
  assert.ok(result.paths.releasePrior.edgePercent > result.paths.dropFive.edgePercent);
  assert.ok(result.hindsightRangePercent[1] >= result.paths.releasePrior.edgePercent);
  assert.ok(result.hindsightRangePercent[0] <= result.paths.dropFive.edgePercent);
  const s = summarizeRoundReviewLags([{ reviews, roundLags: result }]);
  assert.equal(s.earlyReleaseChangedFills, 1);
  assert.equal(s.policies.releasePrior.weakestLeaveOneOutPercent, null);
  assert.ok(s.meanEarlyReleaseVsUnlinkedPoints > 0);
});
