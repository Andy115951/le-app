const test = require("node:test");
const assert = require("node:assert/strict");
const { auditOnlineCutoffWeights, fitOnlineCutoffWeights } = require("../lib/top-up-cutoff-online");
const { worstWitness, checkWitnessPrice } = require("../lib/top-up-shared-cutoff-bound");

const months = Array.from({ length: 24 }, (_, i) => new Date(Date.UTC(2020, i, 1)).toISOString().slice(0, 7));
const keys = ["earliest", "swing", "swingAlias", "steady"];
const panel = (from = Infinity, shift = 0) => ({
  id: "synthetic", months, lanes: months.map((_, i) => [0, 1].map((late) => {
    const weight = late ? 100 : 200, swing = i >= from ? shift : late ? -0.25 : 0.75;
    return { weight, payoff: { earliest: 0, swing: weight * swing, swingAlias: weight * swing, steady: weight * 0.1 } };
  }))
});

test("warm-up aliases share candidate mass and both adaptive rules stay normalized", () => {
  const fit = fitOnlineCutoffWeights([panel()], keys);
  assert.equal(fit.groups, 2);
  assert.deepEqual(fit.prior, { earliest: 0.5, swing: 0.125, swingAlias: 0.125, steady: 0.25 });
  assert.ok(fit.steps[0].mean.swing > fit.steps[0].mean.steady);
  assert.ok(fit.steps[0].worst.swing < fit.steps[0].worst.earliest);
  for (const { mean, worst } of fit.steps) {
    for (const weights of [mean, worst]) {
      assert.ok(Object.values(weights).every((weight) => weight >= 0 && weight <= 1));
      assert.ok(Math.abs(Object.values(weights).reduce((a, b) => a + b, 0) - 1) < 1e-12);
    }
  }
});

test("the embargo month changes the second decision, not the first", () => {
  const initial = fitOnlineCutoffWeights([panel()], keys);
  const changed = fitOnlineCutoffWeights([panel(12, -0.4)], keys);
  assert.deepEqual(initial.prior, changed.prior);
  assert.deepEqual(initial.steps[0], changed.steps[0]);
  assert.equal(changed.steps[0].trainedThrough, months[11]);
  assert.equal(changed.steps[1].trainedThrough, months[12]);
  assert.notDeepEqual(initial.steps[1].mean, changed.steps[1].mean);
});

test("online scoring keeps the same full cutoff stress and only held-out funding months", () => {
  const audit = auditOnlineCutoffWeights([panel()], keys, { worstWitness, checkWitnessPrice });
  assert.deepEqual(audit.steps.map(({ month }) => month), months.slice(13));
  assert.equal(audit.frozenPrior.meanEarliestWeight, 0.5);
  assert.ok(audit.onlineWorst.oneSharedSkip.edgePercent > audit.onlineMean.oneSharedSkip.edgePercent);
  assert.ok(audit.onlineMean.endpoints[0].sameCutoffPercent > 0);
  assert.ok(audit.onlineMean.endpoints[0].nextCutoffPercent < 0);
  for (const result of [audit.frozenPrior, audit.onlineMean, audit.onlineWorst]) {
    assert.ok(result.oneSharedSkip.edgePercent <= result.allCutoffs.edgePercent + 1e-12);
    assert.ok(result.oneSharedSkip.missed.every((month) => months.slice(13).includes(month)));
  }
});
