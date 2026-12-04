const assert = require("node:assert/strict");
const test = require("node:test");
const { pairReviewPlacebos } = require("../lib/top-up-review-placebo");
const { replayReviewEntries } = require("../lib/top-up-review-entry");
const { attachShortWaitSignals } = require("../lib/top-up-short-wait");

const day = (i) => new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10);
const event = (i, props = {}) => ({ date: day(i), index: i, priorCloseDate: day(i - 1), episode: day(1), depth: 16,
  dailyDrop: 3, firstChange: i, lastChange: i + 1, edge: 0, ...props });

test("same-episode matches use known depth and shock magnitude, not future payoff", () => {
  const anchor = event(10);
  const before = event(6, { depth: 17, edge: -50 });
  const geometric = event(13, { depth: 16.5, edge: -60 });
  const favorable = event(16, { depth: 18, edge: 100 });
  const ineligible = [
    event(8, { lastChange: 10 }), event(15, { priorCloseDate: anchor.priorCloseDate }), event(14, { episode: day(2) }),
    event(9), event(15, { dailyDrop: 4.6 }), event(20, { depth: 19.1 }), event(56)
  ];
  const [result] = pairReviewPlacebos([anchor], [...ineligible, before, favorable, geometric]);
  assert.equal(result.before, before);
  assert.equal(result.after, geometric);
  assert.equal(result.closest, geometric);
  assert.deepEqual(result.coverage, { eligibleNearby: 5, similarDepth: 4, similarDepthAndDrop: 3 });
});

test("price nearby non-review shocks with unchanged principal and a disjoint affected fill interval", () => {
  const closes = [100, 95, 89, 84, 88, 83];
  const market = Array.from({ length: 40 }, (_, i) => ({ date: day(i), adjustedClose: closes[i] ?? 83 }));
  const rows = attachShortWaitSignals(market.slice(2).map(({ date }) => ({ date, nav: date === day(5) ? 80 : date === day(7) ? 125 : 100,
    headroom: 400, minOrderCents: 100 })), market);
  const protocol = { waitSessions: 22, reservePercent: 50, budgetCents: 400, purchaseFeeBps: 0 };
  const { history } = replayReviewEntries({ rows, market, protocol, includePlacebo: true });
  assert.equal(history.priced, 1);
  const { placebo } = history;
  assert.equal(placebo.eligibleTriggers, 1);
  assert.equal(placebo.all.before.matchedReviews, 0);
  assert.equal(placebo.all.before.differenceByEpisodePoints, null);
  assert.equal(placebo.all.after.matchedReviews, 1);
  assert.equal(placebo.pairs[0].after.date, day(6));
  assert.equal(placebo.all.after.reviewMeanByEpisodePercent, 12.5);
  assert.ok(Math.abs(placebo.all.after.differenceByEpisodePoints - 22.5) < 1e-8);
});
