const assert = require("node:assert/strict");
const test = require("node:test");
const { reviewDates, replaySouthernReviewQueue } = require("../lib/qdii-southern-review-queue");

test("coalesce reviewed Nasdaq closes only when the fund next opens", () => {
  const rows = ["04", "09", "10", "11"].map((d, index) => ({ date: "2030-01-" + d, index }));
  const market = [["02", 100], ["03", 89], ["04", 83], ["07", 79], ["08", 77], ["09", 80], ["10", 78]]
    .map(([d, adjustedClose]) => ({ date: "2030-01-" + d, adjustedClose }));
  assert.deepEqual(reviewDates(rows, market), [{
    date: "2030-01-09", index: 1, level: 20,
    signals: [{ closeDate: "2030-01-04", episode: "2030-01-03", levels: [15] },
      { closeDate: "2030-01-07", episode: "2030-01-03", levels: [20] }]
  }]);
});

test("same-day funds are eligible only in the explicit arm; deadline ties are not credited", () => {
  const rows = Array.from({ length: 50 }, (_, index) => ({
    index, date: new Date(Date.UTC(2030, 0, index + 1)).toISOString().slice(0, 10),
    nav: index === 22 ? 1 : 2, headroom: 10000, minOrderCents: 100
  }));
  const deposits = [rows[0], rows[22]];
  const result = replaySouthernReviewQueue({ rows, deposits, budgetCents: 1000,
    protocol: { waitSessions: 22, reservePercent: 50, purchaseFeeBps: 0 }, reviews: [rows[22]] });
  assert.equal(result.fullyMatched, true);
  assert.deepEqual(result.earlyReleaseByPolicy.review15And20, []);
  assert.deepEqual(result.earlyReleaseByPolicy.review15And20SameDay,
    [{ date: rows[22].date, lag: 0, releaseDate: rows[22].date }]);
  assert.equal(result.fillComparisons[0].changedFillDays, 0);
  assert.equal(result.fillComparisons[1].changedFillDays, 2);
  assert.ok(result.fillComparisons[1].terminalDifferencePoints > 0);
});
