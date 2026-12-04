const assert = require("node:assert/strict");
const test = require("node:test");
const { quarterControls } = require("../lib/top-up-normalized-drop-placebo");

const lots = Array.from({ length: 5 }, (_, i) => ({
  scheduledDate: `2030-0${i + 1}-14`
}));
const active = [false, true, false, false, true];

test("enumerates unique quarter-matched arrangements and separately reports equal actual cash days", () => {
  const values = [1, 4, -1, 2, 5];
  const result = quarterControls({ lots, active, score: (lags) => {
    assert.equal(lags.slice(0, 3).filter(Boolean).length, 1);
    assert.equal(lags.slice(3).filter(Boolean).length, 1);
    if (lags[2] && lags[3]) return null;
    return { edgeVsEarliestPercent: lags.reduce((sum, use, i) => sum + (use ? values[i] : 0), 0),
      cashWeightedDays: lags[3] ? 1.5 : 1 };
  } });
  assert.equal(result.arrangements, 6);
  assert.deepEqual(result.quarterCounts, [{ quarter: "2030-Q1", eligibleMonths: 3, triggerCount: 1 },
    { quarter: "2030-Q2", eligibleMonths: 2, triggerCount: 1 }]);
  assert.deepEqual(result.observed, { edgeVsEarliestPercent: 9, cashWeightedDays: 1 });
  assert.equal(result.comparable.count, 5);
  assert.equal(result.comparable.lower, 4);
  assert.equal(result.comparable.equal, 1);
  assert.equal(result.comparable.higher, 0);
  assert.deepEqual(result.sameActualCashDays.rangePercent, [4, 9]);
  assert.equal(result.sameActualCashDays.count, 3);
});

test("refuses to infer rank from a cap, no alternative, invalid dates, or unmatched observed capital", () => {
  const parity = () => ({ edgeVsEarliestPercent: 0, cashWeightedDays: 0 });
  assert.deepEqual(quarterControls({ lots, active, maxArrangements: 4, score: parity }),
    { status: "arrangement_limit", atLeast: 5, limit: 4 });
  assert.deepEqual(quarterControls({ lots, active: active.map(() => false), score: parity }),
    { status: "no_alternative", arrangements: 1 });
  assert.deepEqual(quarterControls({ lots, active, score: () => null }), { status: "unmatched_observed", arrangements: 6 });
  assert.throws(() => quarterControls({ lots: [lots[0], lots[0]], active: [true, false], score: parity }), /one chronologically/);
});
