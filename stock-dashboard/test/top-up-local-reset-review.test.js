const test = require("node:test");
const assert = require("node:assert/strict");
const { scanLocalReviews, scanLocalDrawdownSnapshots, scanReboundReviews, reviewResetStudy, dealingReviewDates, rotatedComparators } =
  require("../lib/top-up-local-reset-review");

const dateAt = (from, offset) => new Date(Date.parse(from) + offset * 86400000).toISOString().slice(0, 10);
const series = (prices, from = "2030-01-01") => prices.map((adjustedClose, i) =>
  ({ date: dateAt(from, i), adjustedClose }));

test("a shallow spell must last the required number of consecutive closes to rearm", () => {
  const market = series([100, 100, 100, 100, 100, 84, 78, 100, 100, 85, 100, 100, 100, 84, 77]);
  const result = scanLocalReviews(market, 4, 3);
  assert.deepEqual(result.map(({ date, level }) => [date, level]), [
    [market[5].date, 15], [market[6].date, 20], [market[13].date, 15], [market[14].date, 20]
  ]);
  assert.equal(result[2].episode, market[13].date);
});

test("warmup cannot manufacture a review and a gap through both levels counts once", () => {
  const market = series([100, 100, 100, 100, 78, 77, 100, 100, 79]);
  const result = scanLocalReviews(market, 4, 2);
  assert.deepEqual(result, [{ date: market[8].date, episode: market[8].date, level: 20 }]);
});

test("Local drawdown snapshots preserve existing review dates and cannot use a future peak or reset", () => {
  const market = series([...Array(253).fill(100), 90, 80, ...Array(22).fill(91), 84]);
  const before = scanLocalDrawdownSnapshots(market.slice(0, -1));
  const all = scanLocalDrawdownSnapshots(market);
  assert.deepEqual(all.slice(0, -1), before);
  assert.equal(all[2].episode, market[253].date);
  assert.equal(all[2].index, 254);
  assert.ok(Math.abs(all[2].depth - 20) < 1e-8);
  assert.equal(before.at(-1).episode, null);
  assert.equal(all.at(-1).episode, market.at(-1).date);
  assert.deepEqual(scanLocalReviews(market), [{ date: market[254].date, episode: market[253].date, level: 20 },
    { date: market.at(-1).date, episode: market.at(-1).date, level: 15 }]);
});

test("A sustained half recovery rearms at the rebound peak rather than the old high", () => {
  const market = series([100, 85, 78, 92, 91, 93, 79, 73]);
  const { reviews, reboundRearms } = scanReboundReviews(market, 3);
  assert.deepEqual(reboundRearms, [market[5].date]);
  assert.deepEqual(reviews.map(({ date, level }) => [date, level]), [[market[1].date, 15], [market[2].date, 20],
    [market[6].date, 15], [market[7].date, 20]]);
  assert.notEqual(reviews[0].episode, reviews[2].episode);
});

test("An interrupted or expired rebound streak cannot rearm or replay a crossing", () => {
  const market = series([100, 77, 93, 92, 83, ...Array(280).fill(82), 65]);
  const { reviews, reboundRearms } = scanReboundReviews(market, 3);
  assert.deepEqual(reviews, [{ date: market[1].date, episode: market[1].date, level: 20 }]);
  assert.deepEqual(reboundRearms, []);
  const withFuture = scanReboundReviews([...market, ...series([85, 86, 85, 67], "2031-01-01")], 3);
  assert.deepEqual(withFuture.reviews.slice(0, reviews.length), reviews);
});

test("use only already completed prior market dates for a dealing-day review", () => {
  const market = series([100, 80, 79, 85, 90]);
  const rows = [market[0], market[1], market[4]];
  assert.deepEqual(dealingReviewDates(rows, market, new Set([market[1].date]), new Set([market[2].date])), [
    { global: false, local: false }, { global: false, local: false }, { global: true, local: true }
  ]);
});

test("blind controls preserve every delay count within each global lag group", () => {
  const base = [0, 22, 22, 22, 10, 10, 22];
  const candidate = [0, 3, 22, 0, 9, 10, 22];
  const controls = rotatedComparators(base, candidate);
  assert.ok(controls.length > 0);
  for (const alternative of controls) {
    assert.notDeepEqual(alternative, candidate);
    for (const lag of new Set(base)) {
      const inGroup = (plan) => plan.filter((_, i) => base[i] === lag).sort((a, b) => a - b);
      assert.deepEqual(inGroup(alternative), inGroup(candidate));
    }
  }
  assert.deepEqual(rotatedComparators(base, base), []);
});

test("new nested reviews can speed the same scheduled funds without creating new contributions", () => {
  const from = "2030-01-01";
  const market = series([200, ...Array(369).fill(100), 79, ...Array(114).fill(96)], "2029-01-01");
  const rows = market.filter(({ date }) => date >= from).map(({ date, adjustedClose: nav }) =>
    ({ date, nav, headroom: Infinity, minOrderCents: 100 }));
  const report = reviewResetStudy({ market, rows, from });
  assert.equal(report.marketSignals.fullHistoryDates, 0);
  assert.equal(report.marketSignals.addedDates, 1);
  assert.equal(report.marketSignals.containingFullHistoryRounds, 1);
  const lane = report.full[1];
  assert.equal(lane.status, "priced");
  assert.ok(lane.acceleratedByLocal > 0);
  assert.equal(lane.principalCents, lane.months * 4000);
  assert.ok(Math.abs(lane.meanActualCashDays.plusLocal - lane.meanActualCashDays.sameDelayControl) < 1e-10);
  const constrained = reviewResetStudy({ market, from, rows: rows.map((row) => ({ ...row, headroom: 0 })) });
  assert.equal(constrained.full[1].status, "unmatched_principal");
  assert.equal(constrained.full[1].plusLocalVsEarliestPercent, null);
});
