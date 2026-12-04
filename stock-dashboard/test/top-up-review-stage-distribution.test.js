const test = require("node:test");
const assert = require("node:assert/strict");
const { outcome, auditStageDistribution } = require("../lib/top-up-review-stage-distribution");

const menu = ["early", "steady", "fragile"].map((id) => ({ id }));
const rounds = (steady, fragile) => steady.map((v, i) => ({
  episode: `fictional-${i + 1}`, status: "matched", choices: {
    early: { weakest: 0 }, steady: { weakest: v }, fragile: { weakest: fragile[i] }
  }
}));

test("ties do not win, and restoring a round preserves its weight in the average", () => {
  assert.equal(outcome([], 0), null);
  assert.deepEqual(outcome([0.1, 0, -0.1, 0.5, -0.5], 0.1), {
    rounds: 5, wins: 1, losses: 1, ties: 3, winFraction: 0.2, meanPercent: 0,
    worstRoundPercent: -0.5, meanWithOneRestoredPercent: -0.1
  });
  assert.equal(outcome([0, -1], 0).meanWithOneRestoredPercent, -0.5);
});

test("freeze the guarded majority from training rather than choosing on the later oracle", () => {
  const train = rounds([0.2, 0.2, 0.2, 0], [2, 0.2, 0.2, -1]);
  const later = rounds([-0.2, -0.2, 0, 0], [1, 0.2, 0.2, 0]);
  const [study] = auditStageDistribution(menu, train, { fund: later, oneRound: later.slice(0, 1), empty: [] }).hurdles;
  assert.equal(study.frozenRule, "steady");
  assert.equal(study.trainingPassedMajority, true);
  assert.deepEqual(study.hindsightPanels, ["fund"]);
  assert.equal(study.hindsightMostWinsUnderGuard.rule, "fragile");
  assert.equal(study.panels.fund.frozen.losses, 2);
  assert.equal(study.panels.fund.oracle.wins, 3);
  assert.equal(study.panels.empty.oracle, null);
});

test("an oracle can combine distinct winning rounds even if no guarded rule passes a majority", () => {
  const train = rounds([0.2, 0.2, 0, 0], [0, -0.2, 0.02, 0.2]);
  const result = auditStageDistribution(menu, train, { fund: train }).hurdles;
  assert.equal(result[0].frozenRule, "early");
  assert.equal(result[0].panels.fund.oracle.wins, 4);
  assert.equal(result[1].panels.fund.oracle.wins, 3);
  assert.equal(result[1].panels.fund.mostWinsUnderGuard.byPanel.fund.wins, 2);
});
