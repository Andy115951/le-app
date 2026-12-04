const test = require("node:test");
const assert = require("node:assert/strict");
const { priceRoundAccess, traceReviewAccess, summarizeRoundAccess } = require("../lib/top-up-review-round-access");

const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
const reviews = [{ level: 15, index: 0 }, { level: 20, index: 1 }];
const rows = Array.from({ length: 10 }, (_, i) => ({ date: `2024-01-${String(i + 1).padStart(2, "0")}`,
  nav: 100 + 5 * i, headroom: 10000, minOrderCents: 100, bucket: i === 0 ? "drop" : "neither" }));

test("a moved shallow receipt and a timely deep receipt share one daily quota without losing either lot", () => {
  const arrivals = [{ level: 15, index: 1 }, { level: 20, index: 1 }];
  const traced = traceReviewAccess(rows.slice(1), arrivals, 10000, protocol, [0, 0]);
  assert.deepEqual(traced.amounts.slice(0, 3), [10000, 10000, 0]);
  assert.equal(traced.invested, 20000);
  const study = priceRoundAccess(rows, reviews, protocol, 10000, 9);
  const collided = study.scenarios.find(({ sameDay }) => sameDay);
  assert.deepEqual(collided.offsets, [1, 0]);
  assert.equal(collided.principalCents, 20000);
  assert.deepEqual(collided.locked.releaseAndBuyDeeper.lags, [0, 0]);
  assert.equal(collided.locked.releaseAndBuyDeeper.edgePercent, 0);
});

test("refresh reads the next eligible signal and each comparison needs complete settlement", () => {
  const result = priceRoundAccess(rows, [reviews[0]], protocol, 10000, 9);
  assert.deepEqual(result.scenarios[1].locked.dropOne.lags, [1]);
  assert.deepEqual(result.scenarios[1].refreshed.dropOne.lags, [0]);
  const limited = priceRoundAccess(rows.map((r, i) => ({ ...r, headroom: i < 2 ? 10000 : 0 })),
    reviews, protocol, 10000, 9);
  assert.equal(limited.status, "incomplete_pair");
  const summary = summarizeRoundAccess([{ roundAccess: result }, { roundAccess: limited }]);
  assert.equal(summary.matchedRounds, 1);
  assert.equal(summary.incompleteRounds, 1);
  assert.ok(summary.outcome.locked.dropOne.weakestPercent <= summary.outcome.locked.dropOne.onTimePercent);
});

test("actual stage splits share residual quota and cannot be priced as a mixture of separate queues", () => {
  const calendar = rows.slice(0, 4).map((row) => ({ ...row, headroom: 400 }));
  const lot = 600;
  const single = (percent) => traceReviewAccess(calendar, [reviews[0]], lot, protocol, [2], [percent]);
  assert.deepEqual(single(0).amounts, [400, 200, 0, 0]);
  assert.deepEqual(single(50).amounts, [300, 0, 300, 0]);
  assert.deepEqual(single(100).amounts, [0, 0, 400, 200]);
  const both = traceReviewAccess(calendar, reviews, lot, protocol, [2, 1], [25, 75]);
  assert.deepEqual(both.amounts, [400, 200, 400, 200]);
  assert.equal(both.invested, 2 * lot);
});
