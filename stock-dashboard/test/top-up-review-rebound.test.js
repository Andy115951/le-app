const test = require("node:test");
const assert = require("node:assert/strict");
const { knownBeforeCutoff, releaseLags, priceReviews } = require("../lib/top-up-review-rebound");

test("only new confirmed closes can release a two-rise or further-dip order", () => {
  const prices = [100, 90, 91, 92, 90, 100, 91];
  const market = prices.map((adjustedClose, i) => ({ adjustedClose, date: "2024-01-0" + (i + 1) }));
  const days = [4, 5, 6, 7, 8].map((day) => ({ date: "2024-01-0" + day }));
  const known = knownBeforeCutoff(days, market);
  assert.deepEqual(known, [2, 3, 4, 5, 6]);
  assert.deepEqual(releaseLags(market, known, 0, 1), {
    earliest: 0, fixedOne: 1, fixedFive: 5, recoverPreReviewClose: 3, twoFreshUpCloses: 5, freshDipOnePercent: 2
  });
  assert.equal(releaseLags(market, [1, 3, 4, 5, 6], 0, 1).twoFreshUpCloses, 1);
});

test("priced reviews use one common mark and exclude immature reviews", () => {
  const market = Array.from({ length: 35 }, (_, i) => ({
    date: new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: i === 0 ? 100 : 79
  }));
  const schedule = (nav) => market.map(({ date }, i) => ({
    date, nav: nav[i] ?? 10, headroom: Infinity, minOrderCents: 100
  }));
  const rows = [schedule([10, 10, 10, 5]), schedule([10, 10, 10, 20])];
  const result = priceReviews(market, rows, "2024-01-01");
  assert.equal(result.pending, 0);
  assert.equal(result.priced.length, 1);
  const [review] = result.priced;
  assert.equal(review.level, 20);
  assert.equal(review.date, "2024-01-03");
  assert.equal(review.mark, "2024-01-25");
  assert.deepEqual(review.values.map((values) => values.slice(0, 2)), [[0, 50], [0, -25]]);
  assert.deepEqual(priceReviews(market, rows.map((one) => one.slice(0, 24)), "2024-01-01"), { pending: 1, priced: [] });
});
