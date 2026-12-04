const test = require("node:test");
const assert = require("node:assert/strict");
const { analogReviewSignals, auditStageAnalogs } = require("../lib/top-up-review-stage-analogs");
const { alignReviewSignals } = require("../lib/top-up-review-entry");

test("analog stages use first crossings only and coalesce a same-session double crossing", () => {
  const start = Date.parse("2000-01-01");
  const market = [...Array(253).fill(100), 86, 81, 80, 100, 79, 78, 77].map((adjustedClose, i) =>
    ({ adjustedClose, date: new Date(start + i * 86400000).toISOString().slice(0, 10) }));
  const signals = analogReviewSignals(market, [13, 18]);
  assert.deepEqual(signals.map(({ index, level, combined }) => [index, level, combined]),
    [[253, 15, false], [254, 20, false], [257, 20, true]]);
  const entries = alignReviewSignals(market, signals);
  assert.deepEqual(entries.map(({ index, level }) => [index, level]), [[254, 15], [255, 20], [258, 20]]);
  assert.throws(() => analogReviewSignals(market, [14, 19]), /locked training-only analog thresholds/);
});

test("augmentation gives one weight to each old episode and leaves later review outcomes untouched", () => {
  const base = "fixed:0:0", keys = [base, "wait"];
  const make = (episode, value) => ({ episode, initialStage: 15, lanes: [{ [base]: 0, wait: value }] });
  const old = [make("first", 0), make("second", 0)];
  const analog = [make("first", 20), make("third", 1), make("fourth", 1), make("unmatched-true", 20)];
  const result = auditStageAnalogs(old, { "12/17": analog }, { fund: [make("test", -0.25)] }, keys,
    ["first", "second", "unmatched-true"]).analogs["12/17"];
  assert.equal(result.analogRounds, 4);
  assert.equal(result.additionalDistinctRounds, 2);
  assert.equal(result.overlappingRounds, 2);
  const selection = result.distinctAugmentation.shared.points[0];
  assert.equal(selection.timelyPercent, 0.25);
  assert.equal(selection.rule15, "wait");
  assert.equal(selection.frozenHoldouts.fund.weakestPercent, -0.25);
  assert.equal(selection.frozenHoldouts.fund.respectsLossBudget, false);
});
