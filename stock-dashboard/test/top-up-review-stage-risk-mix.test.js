const test = require("node:test");
const assert = require("node:assert/strict");
const { solveRiskMix, scoreRiskMix } = require("../lib/top-up-review-stage-risk-mix");

const base = "fixed:0:0", keys = [base, "a", "b"];
const lanes = (a, b) => ({ [base]: 0, a, b });

test("the risk mix can hedge loss constraints and the shared restored round can erase the benefit", () => {
  const rounds = [{ episode: "synthetic", riskLanes: {
    early: [lanes(4, 0)], full: [lanes(-1, 1)], terminal: [lanes(-1, 1)]
  } }];
  const cohort = [{ id: "synthetic", rounds }];
  const fit = solveRiskMix(cohort, keys, 0, false);
  assert.deepEqual(fit.weights, { a: 0.5, b: 0.5 });
  assert.deepEqual(fit.achieved, { earlyImprovementPoints: 2, fullImprovementPoints: 0, terminalPercent: 0 });
  assert.equal(fit.earlyUpperPoints, 2);
  assert.equal(solveRiskMix(cohort, keys, 0, true).earlyUpperPoints, 0);
});

test("each lower outcome chooses one common lane before taking the weighted expectation", () => {
  const cohort = [{ id: "synthetic", rounds: [{ episode: "round", riskLanes: {
    early: [lanes(1, 3), lanes(3, 1)], full: [lanes(-2, 2), lanes(3, 3)], terminal: [lanes(1, 1), lanes(0, 0)]
  } }] }];
  assert.deepEqual(scoreRiskMix(cohort, { a: 0.5, b: 0.5 }, false), {
    earlyImprovementPoints: 2, fullImprovementPoints: 0, terminalPercent: 0
  });
});
