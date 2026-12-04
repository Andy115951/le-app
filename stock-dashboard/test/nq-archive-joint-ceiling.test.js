const test = require("node:test");
const assert = require("node:assert/strict");
const { pickWorstScheduleCeiling, compareJpxIncrement } = require("../lib/nq-archive-joint-ceiling");

function lane(rows) {
  const lots = rows.map(([date, flag, delta]) => ({ date, bits: flag === null ? null : [flag], delta }));
  return { lots, baseline: 100, score: (lags) => lots.reduce((sum, row, i) => sum + (lags[i] ? row.delta : 0), 0) };
}

test("Joint oracle assigns one action per pattern shared by schedules and sends uncovered dates to earliest", () => {
  const lanes = [lane([["2030-01-01", true, 3], ["2030-01-02", false, -2], ["2030-02-03", null, 90]]),
    lane([["2030-01-01", true, -2], ["2030-02-01", false, 3]])];
  const oracle = pickWorstScheduleCeiling(lanes, 1);
  assert.equal(oracle.uniquelyCoveredDates, 3);
  assert.deepEqual(oracle.relaxedSeparateScheduleCeilingPercent, [3, 3]);
  assert.equal(oracle.worstPercent, 1);
  assert.equal(oracle.worstAfterDateCancelPercent, -2);
  assert.equal(oracle.directlyOptimizedOneDateCancelCeilingPercent, 0);
  assert.equal(pickWorstScheduleCeiling(lanes, 2).eligiblePatterns, 1);
  assert.equal(pickWorstScheduleCeiling(lanes, 2).worstPercent, 0);
});

test("A lower nominal-gain mapping can be the one robust to cancelling any one date", () => {
  const lanes = [lane([["2030-01-01", true, 10], ["2030-02-01", true, -2], ["2030-01-02", false, 3], ["2030-02-02", false, 3]]),
    lane([["2030-01-01", true, 10], ["2030-02-01", true, -3], ["2030-01-02", false, 4], ["2030-02-02", false, 4]])];
  const oracle = pickWorstScheduleCeiling(lanes, 2);
  assert.equal(oracle.worstPercent, 14);
  assert.equal(oracle.worstAfterDateCancelPercent, 4);
  assert.equal(oracle.directlyOptimizedOneDateCancelCeilingPercent, 4);
  const opposing = [lanes[0], lane([["2030-01-01", true, 10], ["2030-02-01", true, -7],
    ["2030-01-02", false, 3], ["2030-02-02", false, 3]])];
  const stressed = pickWorstScheduleCeiling(opposing, 2);
  assert.equal(stressed.worstPercent, 9);
  assert.equal(stressed.worstAfterDateCancelPercent, -1);
  assert.equal(stressed.directlyOptimizedOneDateCancelCeilingPercent, 3);
});

test("Added JPX states are compared only on matched coverage, with one lookup per date", () => {
  const laneA = lane([["2030-01-02", true, 3], ["2030-02-01", true, -6], ["2030-03-01", true, 99],
    ["2030-04-01", null, 100]]);
  const laneB = lane([["2030-01-02", true, 4], ["2030-02-01", true, -7]]);
  const checked = [];
  const read = (date) => {
    checked.push(date);
    return { date, unhedged: date === "2030-03-01" ? null : -2, yenHedged: date === "2030-01-02" ? -2 : 0 };
  };
  const r = compareJpxIncrement([laneA, laneB], read);
  assert.deepEqual(checked, ["2030-01-02", "2030-02-01", "2030-03-01"]);
  assert.deepEqual(r.coverage, [{ funded: 4, covered: 2 }, { funded: 2, covered: 2 }]);
  assert.equal(r.comparisons[0].matchedBase.worstPercent, 0);
  assert.equal(r.comparisons[0].matchedExpanded.worstPercent, 3);
  assert.equal(r.comparisons[0].matchedExpanded.directlyOptimizedOneDateCancelCeilingPercent, 0);
  assert.equal(r.comparisons[1].matchedExpanded.worstPercent, 0);
  assert.equal(laneA.lots[2].bits.length, 1);
  assert.throws(() => compareJpxIncrement([laneA, laneB], () => ({ date: "2030-01-01" })), /match its modeled/);
});
