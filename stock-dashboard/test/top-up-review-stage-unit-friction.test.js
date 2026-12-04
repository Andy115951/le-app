const test = require("node:test");
const assert = require("node:assert/strict");
const { netEdge } = require("../lib/top-up-joint-friction");
const { auditUnitFriction, repriceUnitCosts } = require("../lib/top-up-review-stage-unit-friction");

const base = "fixed:0:0", keys = [base, "wait"];
const make = (gross, exposure, weight) => ({
  initialStage: 15, laneBaselineUnits: [weight], fundedPrincipalCents: 100,
  lanes: [{ [base]: 0, wait: netEdge(gross, exposure, 0, 10, 0) }],
  costLanes: [{ [base]: [0, 0], wait: [gross, exposure] }]
});

test("repricing changes the premium on moved units, not the underlying quantity or dates", () => {
  const input = make(0.8, 0.5, 2);
  assert.deepEqual(repriceUnitCosts([input], keys, 10), [input]);
  const [zero] = repriceUnitCosts([input], keys, 0);
  assert.deepEqual(zero.laneBaselineUnits, input.laneBaselineUnits);
  assert.equal(zero.lanes[0].wait, 0.8);
  const broken = { ...input, lanes: [{ [base]: 0, wait: 3 }] };
  assert.throws(() => repriceUnitCosts([broken], keys, 0), /reproduce the locked 10 bp payoff/);
});

test("the originally fitted rule stays frozen at every retrospective fee", () => {
  const train = [make(0.3, 1, 1)];
  const report = auditUnitFriction(train, { fund: [make(0.1, 1, 1)] }, keys).stress.noRestore.shared;
  assert.equal(report.fitted.rule15, "wait");
  assert.ok(report.curve[0].frozen.fund.weakestPercent > 0);
  assert.ok(report.curve.at(-1).frozen.fund.weakestPercent < 0);
  assert.equal(report.curve.at(-1).hindsightAll.rule15, base);
});
