const assert = require("node:assert/strict");
const { test } = require("node:test");
const { MOVES, auditStageFractionScreen } = require("../lib/top-up-review-stage-fraction-screen");

function round(episode, first, missed) {
  return { episode, entries: [episode], laneBaselineUnits: [1, 1],
    lanes: [first, missed].map((scores) => Object.fromEntries(MOVES.map(({ id }) => [id, scores[id] ?? 0]))) };
}

test("fits use only prior rounds; hindsight on funds cannot pick the frozen rule", () => {
  const old = [
    round("2029-01-01", { "25:0": 3, "0:25": 6 }, { "25:0": 2, "0:25": -3 }),
    round("2029-02-01", { "25:0": 2, "0:25": -0.5 }, { "25:0": 1, "0:25": -0.5 })
  ];
  const later = [
    round("2030-01-01", { "25:0": -1, "0:25": 1 }, { "25:0": -1, "0:25": 1 }),
    round("2030-02-01", { "25:0": -1, "0:25": 1 }, { "25:0": -1, "0:25": 1 })
  ];
  const result = auditStageFractionScreen({ "pre2015/index": old, "common/fund": later, "native/fund": later });
  assert.equal(result.rules, 49);
  assert.deepEqual(result.fitted.timely.pick, { id: "0:25", percent: 2.75 });
  assert.deepEqual(result.fitted.guarded.pick, { id: "25:0", percent: 0.5 });
  assert.equal(result.fitted.guarded.tests["common/fund"].oneMiss.oneRoundRestoredPercent, -1);
  assert.deepEqual(result.hindsightLaterFunds.guarded, { id: "0:25", percent: 0.5 });
});

test("missing panels cannot manufacture a winner; zero-score variants tie earliest", () => {
  const old = [round("2029-01-01", {}, {})];
  const result = auditStageFractionScreen({ "pre2015/index": old, "common/fund": [] });
  assert.deepEqual(result.fitted.guarded.pick, { id: "0:0", percent: 0 });
  assert.equal(result.hindsightLaterFunds, null);
  assert.equal(auditStageFractionScreen({ "pre2015/index": [] }).fitted.timely.pick, null);
});
