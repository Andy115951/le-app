const assert = require("node:assert/strict");
const test = require("node:test");
const { auditNormalizedReview } = require("../lib/top-up-review-normalized");
const { attachShortWaitSignals } = require("../lib/top-up-short-wait");

const day = (i) => new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10);
let close = 100;
const market = Array.from({ length: 60 }, (_, i) => {
  const change = i === 21 ? -1.5 : i === 50 ? -2.5 : (i > 28 ? 2 : 0.5) * (i % 2 ? 1 : -1);
  close *= 1 + change / 100;
  return { date: day(i), adjustedClose: close };
});
const rows = attachShortWaitSignals(market.slice(2), market);
const event = (i, fixedOne, status = "priced") => ({ date: rows[i].date, index: i, status, episode: day(3),
  drop: rows[i].bucket === "drop", edges: { fixedOne } });

test("the same-date comparison adds an unusual quiet-market drop and removes an ordinary volatile-market drop", () => {
  const result = auditNormalizedReview(rows, market, [event(20, 3), event(49, -2), event(50, 500, "awaiting_mark")]);
  assert.equal(result.volatilitySessions, 20);
  assert.equal(result.multiple, 2);
  assert.deepEqual(result.all.addedWaitDates, [day(22)]);
  assert.deepEqual(result.all.removedWaitDates, [day(51)]);
  assert.equal(result.all.fixed2Waits, 1);
  assert.equal(result.all.normalizedWaits, 1);
  assert.equal(result.all.normalizedByEpisodePercent, 1.5);
  assert.equal(result.all.fixed2ByEpisodePercent, -1);
  assert.equal(result.all.deltaVsFixed2Points, 2.5);
  assert.equal(result.all.sameCountWithinEpisodeBlindMeanPercent, 0.25);
  assert.equal(result.all.deltaVsBlindPoints, 1.25);
});

test("insufficient warmup is excluded and a same-day or later market revision cannot affect an earlier rule", () => {
  const sample = [event(10, 400), event(20, 3)];
  const result = auditNormalizedReview(rows, market, sample);
  assert.equal(result.excludedForWarmup, 1);
  assert.equal(result.all.reviews, 1);
  const changed = market.map((row, i) => i >= 22 ? { ...row, adjustedClose: row.adjustedClose * 10 } : row);
  assert.deepEqual(result, auditNormalizedReview(rows, changed, sample));
  const wrong = rows.map((row, i) => i === 20 ? { ...row, priorCloseDate: day(20) } : row);
  assert.equal(auditNormalizedReview(wrong, market, sample).excludedForWarmup, 2);
});
