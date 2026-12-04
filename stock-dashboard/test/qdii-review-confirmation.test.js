const assert = require("node:assert/strict");
const { test } = require("node:test");
const { buildReviewConfirmation } = require("../lib/qdii-review-confirmation");

const outcome = (episode, date, markDate, early, fixed, changed = true) => ({
  scoreStatus: "matched", episode, date, markDate, edgeVsEarliestPercent: early, edgeVsFixedOnePoints: fixed, changedFills: changed
});

test("wins against just one control are not confirmation", () => {
  const r = buildReviewConfirmation([
    outcome("alpha", "2029-01-01", "2029-02-01", 2, -1),
    outcome("beta", "2029-03-01", "2029-04-01", 2, -1),
    { scoreStatus: "awaiting_day22_nav", episode: "later", date: "2029-05-01" }
  ]);
  assert.equal(r.changedBlocks, 2);
  assert.equal(r.state, "does_not_beat_both_controls");
  assert.equal(r.blocksBeatingBoth, 0);
  assert.equal(buildReviewConfirmation([]).state, "no_mature_reviews");
  assert.equal(buildReviewConfirmation([outcome("tie", "2029-01-01", "2029-02-01", 0, 1, false)]).state,
    "no_changed_fill_blocks");
});

test("overlap is shared and a favorable average can still depend on one block", () => {
  const reports = [
    outcome("alpha", "2029-01-01", "2029-02-01", 5, 3),
    outcome("alpha", "2029-01-20", "2029-02-15", 3, 1),
    outcome("beta", "2029-02-15", "2029-03-01", 4, 2),
    outcome("gamma", "2029-04-01", "2029-05-01", -1, -0.5)
  ];
  const r = buildReviewConfirmation(reports.reverse());
  assert.equal(r.changedBlocks, 2);
  assert.equal(r.blocks.length, 2);
  assert.equal(r.blocks[0].changedFills, 3);
  assert.deepEqual(r.blocks[0].episodes, ["alpha", "beta"]);
  assert.equal(r.averagedByBlock.edgeVsEarliestPercent, 1.5);
  assert.equal(r.state, "depends_on_one_block");
  assert.equal(r.leaveOneBlockOut[0].edgeVsEarliestPercent, -1);
  assert.equal(buildReviewConfirmation(reports.filter(({ episode }) => episode !== "gamma")).state, "one_changed_fill_block");
});

test("directional consistency still asks for independent validation", () => {
  const r = buildReviewConfirmation([
    outcome("alpha", "2029-01-01", "2029-02-01", 0.2, 0.1),
    outcome("beta", "2029-03-01", "2029-04-01", 0.3, 0.1)
  ]);
  assert.equal(r.state, "directionally_consistent_needs_independent_validation");
  assert.equal(r.blocksBeatingBoth, 2);
  assert.throws(() => buildReviewConfirmation([outcome("bad", "2029-01-01", "2029-02-01", 0.1, 0.1, false)]),
    /original fill evidence/);
});

test("a favorable pair of blocks stays provisional while an observed deeper review is unresolved", () => {
  const matched = [
    outcome("alpha", "2029-01-01", "2029-02-01", 0.2, 0.1),
    outcome("beta", "2029-03-01", "2029-04-01", 0.3, 0.1)
  ];
  const pending = { scoreStatus: "awaiting_day22_nav", episode: "alpha", date: "2029-05-01", level: 20 };
  const report = buildReviewConfirmation([...matched, pending], [
    { scoreStatus: "market_trigger_pending_fund_alignment", episode: "gamma", triggerDate: "2029-03-10",
      earliestFundDate: "2029-03-11", level: 15 }
  ]);
  assert.equal(report.state, "incomplete_review_blocks");
  assert.equal(report.incompleteBlocks, 2);
  assert.equal(report.blocks[0].pending[0].level, 20);
  assert.equal(report.blocks[1].pending[0].date, null);
  assert.equal(report.averagedByBlock.edgeVsEarliestPercent, 0.25);
  assert.equal(buildReviewConfirmation([...matched, { ...pending, episode: "delta" }]).state,
    "directionally_consistent_needs_independent_validation");
});
