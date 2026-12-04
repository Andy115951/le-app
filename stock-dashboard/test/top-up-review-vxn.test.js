const assert = require("node:assert/strict");
const test = require("node:test");
const { auditReviewVxn } = require("../lib/top-up-review-vxn");

const lot = (date, episode, edge, drop = true) => ({ date, episode, drop, level: 15, status: "priced",
  edges: { oneAfterDrop: edge } });
const lots = [
  lot("2025-01-08", "2025-01-02", 4),
  lot("2025-01-10", "2025-01-02", -2),
  lot("2025-02-10", "2025-02-02", 0, false),
  lot("2025-03-10", "2025-03-02", 200),
  { ...lot("2025-04-10", "2025-04-02", 200), status: "awaiting_mark" }
];
const ranks = new Map([
  [lots[0].date, [90, 80]], [lots[1].date, [60, 91]], [lots[2].date, [99, 99]], [lots[3].date, [99, null]]
]);

test("test high VXN only on base drop dates and compare with blind equal wait counts in the same episodes", () => {
  const report = auditReviewVxn(lots, ranks);
  assert.equal(report.pricedBeforeFilter, 4);
  assert.deepEqual(report.missingDates, [lots[3].date]);
  assert.equal(report.all.matchedReviews, 3);
  assert.equal(report.all.matchedEpisodes, 2);
  assert.equal(report.all.ungatedDropReviews, 2);
  assert.equal(report.all.ungatedMeanByEpisodePercent, 0.5);
  const { conservativeLag1, sensitivityLag0 } = report.all;
  assert.deepEqual(conservativeLag1.retainedDates, [lots[0].date]);
  assert.deepEqual(conservativeLag1.suppressedDates, [lots[1].date]);
  assert.equal(conservativeLag1.episodesWithBothDropGroups, 1);
  assert.equal(conservativeLag1.meanByEpisodePercent, 1);
  assert.equal(conservativeLag1.deltaVsUngatedPoints, 0.5);
  assert.equal(conservativeLag1.sameCountWithinEpisodeBlindMeanPercent, 0.25);
  assert.equal(conservativeLag1.deltaVsSameCountBlindPoints, 0.75);
  assert.equal(conservativeLag1.worstOmitEpisodeDeltaVsUngatedPoints, 0);
  assert.equal(sensitivityLag0.meanByEpisodePercent, -0.5);
  assert.equal(sensitivityLag0.deltaVsUngatedPoints, -1);
});

test("a gate changing which episodes trade cannot claim within-episode selection skill", () => {
  const visits = [lots[0], { ...lots[1], episode: "2025-01-09" }];
  const { conservativeLag1 } = auditReviewVxn(visits, ranks).all;
  assert.equal(conservativeLag1.deltaVsUngatedPoints, 1);
  assert.equal(conservativeLag1.episodesWithBothDropGroups, 0);
  assert.equal(conservativeLag1.deltaVsSameCountBlindPoints, 0);
  const uncovered = auditReviewVxn(visits, new Map()).all;
  assert.equal(uncovered.matchedReviews, 0);
  assert.equal(uncovered.ungatedMeanByEpisodePercent, null);
  assert.equal(uncovered.conservativeLag1.deltaVsSameCountBlindPoints, null);
});
