const assert = require("node:assert/strict");
const test = require("node:test");
const { effectiveAvailabilityDates, prioritizeVxnEvidence } = require("../lib/top-up-vxn-evidence-priority");
const { mixedAvailabilityBound } = require("../lib/top-up-vxn-availability-bound");

const describe = (index) => ({ decisionDay: `day-${index}` });

test("one decisive date resolves the sign even though other dates still change the exact value", () => {
  const w = [{ index: 3, payoffs: [-3, -1, 4, 6] }];
  const p = prioritizeVxnEvidence(w, 2, describe);
  assert.deepEqual(effectiveAvailabilityDates(w, 2), [3, 4]);
  assert.deepEqual(p.historicalEdgeRangePercent, [-3, 6]);
  assert.equal(p.worstAdditionalChecks, 1);
  assert.deepEqual(p.next.map(({ decisionDay }) => decisionDay), ["day-3"]);
  assert.deepEqual(p.next[0].lag1.outcomes, ["negative"]);
  assert.deepEqual(p.next[0].lag0.outcomes, ["positive"]);
});

test("shared evidence can resolve the lower and upper paths in different numbers of checks", () => {
  const w = [{ index: 0, payoffs: [-5, -2, -5, -2] }, { index: 1, payoffs: [0, 2, 0, 2] }];
  const p = prioritizeVxnEvidence(w, 2, describe);
  assert.deepEqual(effectiveAvailabilityDates(w, 2), [1, 2]);
  assert.equal(p.worstAdditionalChecks, 2);
  assert.deepEqual(p.next.map(({ decisionDay }) => decisionDay), ["day-1", "day-2"]);
  assert.equal(p.next[0].lag1.worstAdditionalChecks, 0);
  assert.deepEqual(p.next[0].lag0.outcomes, ["negative", "tie"]);
  const b = mixedAvailabilityBound(w, 2);
  assert.deepEqual(p.historicalEdgeRangePercent, [b.lowerEdgePercent, b.upperEdgePercent]);
});

test("nondecisive ranges and large histories do not fabricate an evidence checklist", () => {
  const positive = prioritizeVxnEvidence([{ index: 0, payoffs: [1, 2] }], 1, describe);
  assert.equal(positive.worstAdditionalChecks, 0);
  assert.deepEqual(positive.next, []);
  const tooLarge = Array.from({ length: 9 }, (_, index) => ({ index, payoffs: [0, 1] }));
  assert.equal(prioritizeVxnEvidence(tooLarge, 1, describe).status, "too_many_effective_dates");
  assert.equal(prioritizeVxnEvidence([], 1, describe), null);
});
