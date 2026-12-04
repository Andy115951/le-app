const test = require("node:test");
const assert = require("node:assert/strict");
const { auditUnitWeights, weakestWeighted } = require("../lib/top-up-review-stage-unit-weight");

function bruteForce(panels, restore) {
  let worst = Infinity;
  const visit = (round, numerator, denominator, restored) => {
    if (round === panels.length) {
      worst = Math.min(worst, numerator / denominator);
      return;
    }
    for (const { weight, edge } of panels[round]) {
      visit(round + 1, numerator + weight * edge, denominator + weight, restored);
      if (restore && !restored) visit(round + 1, numerator, denominator + weight, true);
    }
  };
  visit(0, 0, 0, false);
  return worst;
}

test("weighted cutoff separation matches every possible small replay including the restored denominator", () => {
  let seed = 61;
  const next = (max) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 11) % max;
  for (let i = 0; i < 80; i++) {
    const panels = Array.from({ length: 3 }, () => Array.from({ length: 3 }, () => ({
      weight: (next(20) + 1) / 10, edge: (next(31) - 15) / 10
    })));
    for (const restore of [false, true]) {
      assert.ok(Math.abs(weakestWeighted(panels, restore) - bruteForce(panels, restore)) < 1e-9);
    }
  }
});

test("the most shares across the same fund need not be the best arithmetic return across rounds", () => {
  const base = "fixed:0:0", keys = [base, "wait"];
  const input = [3, -1].map((value, i) => ({ initialStage: 15, laneBaselineUnits: [i ? 9 : 1],
    fundedPrincipalCents: 100, lanes: [{ [base]: 0, wait: value }] }));
  const view = auditUnitWeights(input, { fund: input }, keys).weights;
  assert.equal(view.equalEpisode.noRestore.shared.fitted.rule15, "wait");
  assert.equal(view.principal.noRestore.shared.fitted.weakestPercent, 1);
  assert.equal(view.earliestUnits.noRestore.shared.fitted.rule15, base);
  assert.throws(() => auditUnitWeights(input, { fund: [{ ...input[0], laneBaselineUnits: [0] }] }, keys), /positive weights/);
});
