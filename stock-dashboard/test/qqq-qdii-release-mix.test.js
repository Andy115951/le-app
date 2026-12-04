const assert = require("node:assert/strict");
const test = require("node:test");
const { sharedReleaseScenarios, auditQqqQdiiReleaseMix } = require("../lib/qqq-qdii-release-mix");
const { exactMissBudget } = require("../lib/top-up-review-stage-cutoff-reliability");

const lane = (a, b) => ({ "wait:1": a, "wait:2": b, "wait:5": -4, dip1: -4, dip2: -4, twoUp: -4 });
const round = (early, late = early, id = "2030-01-02") => ({
  episode: id, entries: [id], mark: "2030-04-01", lanes: [early, late], laneBaselineUnits: [10, 9]
});
const full = (open, close, later, south = later) => [{
  through: "2026-11-25", split: "2015-01-01", mixtureInput: {
    "common/training-open": [open], "common/training-close": [close],
    "common/holdout-open": [later], "common/holdout-close": [later]
  }
}, { through: "2026-11-25", lots: { 4000: { mixtureInput: { "common/announced": [south], "common/constant200": [south] } } } }];

test("shared cutoff paths and restored rounds reproduce the pure-rule stress calculation", () => {
  const rounds = [round(lane(3, 1), lane(-2, 1)), round(lane(-1, 4), lane(2, -3), "2030-02-01")];
  const paths = sharedReleaseScenarios("test", rounds, { missBudget: 1, restore: true });
  assert.equal(paths.length, 9);
  assert.ok(paths.every(({ missedDates }) => missedDates.length <= 1));
  const worst = Math.min(...paths.map(({ edges }) => edges["wait:1"]));
  assert.ok(Math.abs(worst - exactMissBudget(rounds, "wait:1", 1).oneRoundRestoredPercent) < 1e-12);
});

test("the optimizer can find a positive mixture even when neither pure rule can win both training panels", () => {
  const args = full(round(lane(2, -1)), round(lane(-1, 2)), round(lane(-1, -2)));
  const { designs } = auditQqqQdiiReleaseMix(...args);
  assert.deepEqual(designs.timely.fitEarlier.weights, { "wait:1": 0.5, "wait:2": 0.5 });
  assert.equal(designs.timely.fitEarlier.achievedPercent, 0.5);
  assert.equal(designs.timely.earlierMixOnHoldout.holdoutOpen.weakestPercent, -1.5);
  assert.equal(designs.timely.hindsightIncludingSouthern.upperPercent, 0);
  assert.equal(designs.timely.hindsightIncludingSouthern.waitingOnly.upperPercent, -1);
  assert.equal(designs.timely.hindsightIncludingSouthern.everyNonzeroWaitStrictlyWorseByCertificate, true);
});

test("the trained mix cannot use missing holdout principal or divergent pricing dates", () => {
  const [qqq, southern] = full(round(lane(2, -1)), round(lane(-1, 2)), round(lane(2, null)));
  let { designs } = auditQqqQdiiReleaseMix(qqq, southern);
  assert.equal(designs.timely.earlierMixOnHoldout.holdoutOpen.status, "unmatched_principal_in_holdout");
  assert.ok(designs.timely.hindsightQqqHoldoutOnly.excludedRules.includes("wait:2"));
  qqq.mixtureInput["common/holdout-open"] = [round(lane(2, -1), lane(2, -1), "2030-01-03")];
  assert.throws(() => auditQqqQdiiReleaseMix(qqq, southern), /same review roster/);
});
