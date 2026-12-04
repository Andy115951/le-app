const assert = require("node:assert/strict");
const test = require("node:test");
const { compareStreakBlocks, priorStreaks } = require("../lib/top-up-streak-waits");

test("the streak uses strictly earlier US closes, resets on a flat session and ignores calendar gaps", () => {
  const dates = ["2030-02-01", "2030-02-04", "2030-02-05", "2030-02-06", "2030-02-07", "2030-02-08", "2030-02-11"];
  const market = dates.map((date, i) => ({ date, adjustedClose: [100, 101, 102, 102, 101, 100, 99][i] }));
  assert.deepEqual(priorStreaks(dates.map((date) => ({ date })), market), [0, 0, 1, 2, 0, -1, -2]);
});

function fixture({ from, mark, months, triggerCount, payoff }) {
  const arrivals = [0, 1, 2].map((phase) => Array.from({ length: months }, (_, i) => phase * months + i));
  const streaks = arrivals.flatMap((lane) => lane.map((_, i) => i < triggerCount ? -2 : 0));
  const scoreArrivalPolicy = (lagAt) => {
    const results = arrivals.map((lane) => lane.reduce((sum, i, j) => sum + payoff(lagAt(i, j, lane), j), 0));
    return { meanEdgePercent: results.reduce((a, b) => a + b, 0) / 3,
      phaseEdges: { 1: results[0], 14: results[1], 28: results[2] } };
  };
  return { block: { from, mark, months, scoreArrivalPolicy }, streaks };
}

test("closed training chooses a lag and rotates the same count on later data", () => {
  const train = fixture({ from: "2030-01-01", mark: "2034-12-01", months: 50, triggerCount: 4, payoff: (lag) => Number(lag === 3) });
  const later = fixture({ from: "2035-01-01", mark: "2036-12-01", months: 15, triggerCount: 5, payoff: (lag, j) =>
    lag === 3 ? (j < 5 ? -1 : 1) : Number(lag === 5) });
  const report = compareStreakBlocks(train, later);
  assert.deepEqual(report.mean.chosen.rule, { direction: -1, length: 2, days: 3 });
  assert.equal(report.mean.evaluation.meanEdgePercent, -5);
  assert.equal(report.mean.beatsAllRotatedEveryPhase, false);
  assert.equal(report.mean.worstAfterCancellationMeanPercent, -5);
  for (const control of report.mean.rotated) assert.deepEqual(control.triggers, [5, 5, 5]);
  assert.throws(() => compareStreakBlocks(train, { ...later, block: { ...later.block, from: train.block.mark } }), /settle before/);
});

test("too few training occurrences select earliest even when waiting looks profitable", () => {
  const train = fixture({ from: "2030-01-01", mark: "2034-12-01", months: 50, triggerCount: 3, payoff: (lag) => lag });
  const later = fixture({ from: "2035-01-01", mark: "2036-12-01", months: 15, triggerCount: 5, payoff: (lag) => lag });
  const report = compareStreakBlocks(train, later);
  assert.equal(report.supportedRules, 0);
  assert.equal(report.mean.chosen.rule.days, 0);
  assert.equal(report.weakest.evaluation.meanEdgePercent, 0);
  assert.deepEqual(report.mean.rotated, []);
});
