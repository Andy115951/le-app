const assert = require("node:assert/strict");
const test = require("node:test");
const { attributeWaitChoice } = require("../lib/top-up-wait-frequency-attribution");

test("wait frequency and date selection reconcile separately against the same capital", () => {
  const dates = ["2030-01-04", "2030-02-04", "2030-03-04", "2030-04-04", "2030-05-06"];
  const separated = { status: "separable", lots: dates.map((date, i) =>
    ({ date, early: 1000, increment: [-30, 10, 20, 10, 30][i] })) };
  const input = { separated, covered: dates.map(() => true), waitDays: 5,
    control: [5, 0, 0, 0, 0], candidate: [0, 5, 5, 5, 5],
    baseline: 5000, controlValue: 4970, candidateValue: 5070 };
  assert.deepEqual(attributeWaitChoice(input), {
    status: "exact_count_and_selection_attribution", actualIncrementPoints: 2,
    frequencyIncrementPoints: 0.8, selectionIncrementPoints: 1.2, quarterCount: 2, selectionWithoutBestQuarterPoints: 0
  });
  assert.throws(() => attributeWaitChoice({ ...input, candidateValue: 5080 }), /reproduce both/);
  assert.throws(() => attributeWaitChoice({ ...input, candidate: [0, 3, 5, 5, 5] }), /one fixed delay/);
  const overlap = { status: "cannot_separate_overlapping_lots", firstUnprovenArrival: dates[0] };
  assert.deepEqual(attributeWaitChoice({ ...input, separated: overlap }), overlap);
});
