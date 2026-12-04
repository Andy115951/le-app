const assert = require("node:assert/strict");
const test = require("node:test");
const { auditExecutionEvidence } = require("../lib/top-up-review-execution-evidence");

const lane = (edge, moved = edge !== 0) => ({ "wait:1": edge, "moved:wait:1": moved });
const review = (from, mark, timely, missed) => ({ episode: from, entries: [from], mark, lanes: [timely, missed] });

test("separates no-op fills, changed ties, losses and missing settlements", () => {
  const outcomes = [
    review("2030-01-02", "2030-01-31", lane(0), lane(0)),
    review("2030-02-02", "2030-03-02", lane(1), lane(0)),
    review("2030-03-05", "2030-04-02", lane(-1), lane(-2)),
    review("2030-05-02", "2030-06-02", lane(1), lane(undefined))
  ];
  const { panels, minimumAllWinRounds } = auditExecutionEvidence({ example: outcomes });
  const scores = panels.example["wait:1"];
  assert.deepEqual(minimumAllWinRounds, { 1: 5, 6: 7 });
  assert.deepEqual(scores.atMostOneMiss, { rounds: 4, unmatched: 1, unchanged: 1, changed: 2, wins: 0, losses: 1, tiesAfterChange: 1 });
  assert.equal(scores.timely.optimisticOneSidedTailFloor, 1 / 8);
});

test("overlapping settlement windows do not improve the most optimistic resolution", () => {
  const outcomes = [
    review("2030-01-02", "2030-03-31", lane(1), lane(0)),
    review("2030-01-15", "2030-02-02", lane(-1), lane(0)),
    review("2030-02-02", "2030-02-12", lane(1), lane(0)),
    review("2030-02-20", "2030-03-01", lane(1), lane(0))
  ];
  const result = auditExecutionEvidence({ example: outcomes }).panels.example["wait:1"].timely;
  assert.equal(result.changed, 4);
  assert.equal(result.directionalNonoverlappingRounds, 2);
  assert.equal(result.optimisticOneSidedTailFloor, 1 / 4);
});

test("three fund valuations count once and the second missed cutoff is outside the one-miss stress", () => {
  const row = { episode: "2030-02-01", entries: ["2030-02-05", "2030-02-14"], mark: "2030-03-20",
    lanes: [lane(1), lane(1), lane(1), lane(-1)] };
  const variants = { "common/cathay": [row], "common/guangfa": [row],
    "common/dacheng": [row, review("2030-07-01", "2030-07-30", lane(1), lane(1))] };
  const { fundAgreement } = auditExecutionEvidence(variants);
  assert.equal(fundAgreement.rounds, 1);
  assert.equal(fundAgreement.rules["wait:1"].atMostOneMiss.wins, 1);
  const disagree = { ...row, lanes: [lane(1), lane(-1), lane(1), lane(-1)] };
  assert.equal(auditExecutionEvidence({ ...variants, "common/dacheng": [disagree] })
    .fundAgreement.rules["wait:1"].atMostOneMiss.losses, 1);
});
