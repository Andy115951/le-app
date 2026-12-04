const assert = require("node:assert/strict");
const test = require("node:test");
const { replayReviewEntries, alignReviewEntries } = require("../lib/top-up-review-entry");

const protocol = { waitSessions: 22, reservePercent: 50, budgetCents: 400, purchaseFeeBps: 0 };
const date = (i) => new Date(Date.UTC(2030, 0, 1 + i)).toISOString().slice(0, 10);
const market = Array.from({ length: 70 }, (_, i) => ({ date: date(i),
  adjustedClose: i < 4 ? [100, 89, 84, 78][i] : i < 30 ? 78 : i < 45 ? 105 : 80 }));
const rows = market.map(({ date }, i) => ({ date, nav: i === 4 ? 80 : 100, headroom: 400,
  minOrderCents: 100, bucket: i === 3 ? "drop" : "neither" }));

test("15% and 20% review only once each per episode, with no same-day close lookahead", () => {
  const report = replayReviewEntries({ rows, market, protocol }).history;
  assert.deepEqual(report.events.map(({ level, date: ready, triggerDate }) => [level, ready, triggerDate]),
    [[15, date(3), date(2)], [20, date(4), date(3)], [20, date(46), date(45)]]);
  assert.equal(report.episodes, 2);
  assert.equal(report.priced, 3);
  assert.equal(report.events[2].coalesced, true);
  assert.equal(report.events[0].edges.fixedOne, 12.5);
  assert.equal(report.events[0].edges.oneAfterDrop, 12.5);
  assert.equal(report.events[1].edges.oneAfterDrop, 0);
  assert.equal(report.policies.oneAfterDrop.meanByEpisodePercent, 3.125);
  assert.equal(report.policies.oneAfterDrop.worstWithoutOneEpisodePercent, 0);
  assert.equal(report.policies.oneAfterDrop.omittedEpisodeStart, date(1));
});

test("a market closure maps two unseen review levels to just the deeper first actionable event", () => {
  const holiday = rows.filter(({ date: ready }) => ready !== date(3));
  const first = alignReviewEntries(holiday, market, "history")[0];
  assert.equal(first.date, date(4));
  assert.equal(first.level, 20);
  assert.equal(first.coalesced, true);
  assert.equal(first.triggerDate, date(3));
});

test("pending marks and unmatched principal do not count as zero-return successes", () => {
  const pending = replayReviewEntries({ rows: rows.slice(0, 55), market: market.slice(0, 55), protocol }).history;
  assert.equal(pending.awaitingMark, 1);
  assert.equal(pending.priced, 2);
  const capped = rows.map((row, i) => ({ ...row, headroom: i === 3 ? 400 : 0 }));
  const result = replayReviewEntries({ rows: capped, market, protocol }).history;
  assert.equal(result.unmatchedPrincipal, 3);
  assert.equal(result.policies.fixedOne.meanByEpisodePercent, null);
  assert.equal(result.policies.fixedOne.winningReviews, 0);
});

test("the delayed-entry cost and its optional wait reconcile to one timely baseline", () => {
  const { cutoff } = replayReviewEntries({ rows, market, protocol, includeCutoff: true }).history;
  assert.equal(cutoff.all.reviews, 3);
  const [event] = cutoff.lots;
  assert.equal(event.markDate, date(25));
  const [timely, late, two] = event.scenarios;
  assert.equal(timely.edges.cutoffOnly, 0);
  assert.equal(timely.edges.refreshedSignalTotal, 12.5);
  assert.equal(late.entryDate, date(4));
  assert.equal(late.refreshedDrop, false);
  assert.equal(late.edges.cutoffOnly, 25);
  assert.equal(late.edges.lockedSignalIncrement, -12.5);
  assert.equal(late.edges.lockedSignalTotal, 12.5);
  assert.equal(late.edges.refreshedSignalTotal, 25);
  assert.equal(two.edges.refreshedSignalTotal, 0);
  assert.equal(cutoff.all.offsets[1].changedSignalReviews, 1);
});

test("compare refresh against a previously quiet signal and exclude any unmatched cutoff scenario", () => {
  const refreshed = rows.map((row, i) => i === 5 ? { ...row, bucket: "drop" } : i === 6 ? { ...row, nav: 125 } : row);
  const review = replayReviewEntries({ rows: refreshed, market, protocol, includeCutoff: true }).history.cutoff.lots[1];
  assert.equal(review.lockedDrop, false);
  assert.equal(review.scenarios[1].refreshedDrop, true);
  assert.equal(review.scenarios[1].edges.lockedSignalIncrement, 0);
  assert.ok(review.scenarios[1].edges.refreshedSignalIncrement < 0);

  const scarce = rows.map((row, i) => ({ ...row, headroom: i === 3 ? 400 : i === 8 ? 200 : 0 }));
  const { cutoff } = replayReviewEntries({ rows: scarce, market, protocol, includeCutoff: true }).history;
  assert.equal(cutoff.pricedBeforeCutoffFilter, 1);
  assert.equal(cutoff.all.reviews, 0);
  assert.equal(cutoff.all.offsets[0].byEpisodePoints.cutoffOnly, null);
});
