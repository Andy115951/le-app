const assert = require("node:assert/strict");
const test = require("node:test");
const { auditJointReview } = require("../lib/top-up-review-joint");

const protocol = { reservePercent: 50, waitSessions: 22, purchaseFeeBps: 0 };
const date = (i) => new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10);
const rows = Array.from({ length: 65 }, (_, i) => ({
  date: date(i), nav: i === 4 ? 80 : i === 5 ? 130 : 100, headroom: 4000,
  minOrderCents: 100, bucket: i === 3 ? "drop" : "neither"
}));
const event = (i, level, episode = date(0)) => ({ index: i, date: date(i), level, episode });

test("two review deposits cannot both use the same capacity, changing the sign of a wait", () => {
  const result = auditJointReview(rows, [event(3, 15), event(4, 20)], protocol).sizes;
  const [round] = result[4000].episodes;
  assert.equal(round.status, "matched");
  assert.equal(round.principalCents, 8000);
  assert.equal(round.markDate, date(26));
  assert.equal(round.dropWaits, 1);
  assert.equal(round.policies.oneAfterDrop.daysOverbookedInIsolation, 1);
  assert.equal(round.policies.oneAfterDrop.overbookedInIsolationCents, 2000);
  assert.ok(round.policies.oneAfterDrop.queuedEdgePercent < 0);
  assert.ok(round.policies.oneAfterDrop.isolatedEdgePercent > 0);
  assert.equal(result[4000].all.episodesWithQueueInteraction, 1);
  assert.equal(result[4000].all.episodesWhereSignalChangedFills, 1);
  assert.equal(result[4000].all.closeTwoStageMatchedEpisodes, 1);
  assert.equal(result[80000].episodes[0].status, "unmatched_principal");
  assert.equal(result[80000].all.meanSignalVsEarliestJointPercent, null);
});

test("an unsettled second stage cannot be omitted to score an apparently complete episode", () => {
  const result = auditJointReview(rows, [event(3, 15), event(60, 20)], protocol).sizes[4000];
  assert.equal(result.episodes[0].status, "awaiting_joint_mark");
  assert.equal(result.all.matchedEpisodes, 0);
  assert.equal(result.all.meanSignalVsEarliestJointPercent, null);
  assert.throws(() => auditJointReview(rows, [event(3, 15), event(4, 15)], protocol), /at most one ordered/);
});
