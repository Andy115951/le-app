const assert = require("node:assert/strict");
const test = require("node:test");
const { summarizeOneDayValue } = require("../lib/top-up-one-day-value");

const pair = (earliestValue, nextDayValue) => ({ earliestValue, nextDayValue });

test("break-even weights gains and losses rather than treating all direction errors alike", () => {
  const r = summarizeOneDayValue([pair(100, 101), pair(100, 97)]);
  assert.equal(r.beneficialLots, 1);
  assert.equal(r.harmfulLots, 1);
  assert.equal(r.upperExtraPercent, 0.5);
  assert.equal(r.lowerExtraPercent, -1.5);
  assert.equal(r.fixedWaitExtraPercent, -1);
  assert.equal(r.symmetricBreakEvenPercent, 75);
  assert.equal(r.symmetricAccuracyForHalfPercentExtraEdge, 100);
});

test("independent QDII lots may have equal relative weighting; overlapping portfolio lots retain dollar weighting", () => {
  const pairs = [pair(100, 102), pair(300, 294)];
  assert.equal(summarizeOneDayValue(pairs).symmetricBreakEvenPercent, 75);
  assert.equal(summarizeOneDayValue(pairs, { equalLotWeight: true }).symmetricBreakEvenPercent, 50);
  assert.equal(summarizeOneDayValue([pair(100, 100)]).tiedLots, 1);
  assert.equal(summarizeOneDayValue([pair(100, 100)]).symmetricBreakEvenPercent, null);
  assert.equal(summarizeOneDayValue([]).upperExtraPercent, null);
  assert.equal(summarizeOneDayValue([pair(100, 100.1)]).symmetricAccuracyForHalfPercentExtraEdge, null);
  assert.throws(() => summarizeOneDayValue([pair(0, 1)]), /positive values/);
});
