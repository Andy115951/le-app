const assert = require("node:assert/strict");
const test = require("node:test");
const { compareVolatilityBlocks, priorVolatilityStates } = require("../lib/top-up-volatility-waits");

test("volatility ranks use a complete historical reference and cannot use a dealing day's US close", () => {
  const market = Array.from({ length: 278 }, (_, i) => ({ date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10),
    adjustedClose: i < 273 ? 100 : 80 }));
  const dates = [0, 272, 273, 274, 275].map((index) => ({ date: market[index].date }));
  const states = priorVolatilityStates(dates, market);
  assert.deepEqual(states, [null, null, 1, 2, 2]);
  assert.deepEqual(priorVolatilityStates(dates.slice(0, 3), market.slice(0, 273)), states.slice(0, 3));
});

function window({ from, mark, payoff, unmatched = false }) {
  const months = 48;
  const lanes = Array.from({ length: 3 }, (_, phase) => Array.from({ length: months }, (_, i) => phase * months + i));
  const states = lanes.flatMap((lane) => lane.map((_, i) => i < 10 ? 0 : i < 46 ? 1 : 2));
  const scoreArrivalPolicy = (assign) => {
    const lags = lanes.map((lane) => lane.map(assign));
    if (unmatched && lags.some((lane) => lane.includes(3))) return null;
    const edges = lags.map((lane, day) => lane.reduce((sum, lag, i) => sum + payoff(lag, states[lanes[day][i]]), 0));
    return { phaseEdges: { 1: edges[0], 14: edges[1], 28: edges[2] }, meanEdgePercent: (edges[0] + edges[1] + edges[2]) / 3 };
  };
  return { states, block: { from, mark, months, scoreArrivalPolicy } };
}

test("the unsupported high-volatility bucket inherits the pooled lag and test results do not refit", () => {
  const train = window({ from: "2030-01-01", mark: "2034-12-01", payoff: (lag, state) =>
    lag === 0 ? 0 : state === 2 ? 10 : state === 1 ? -2 : Number(lag === 3) });
  const later = window({ from: "2035-01-01", mark: "2039-12-01", payoff: (lag, state) =>
    lag === 3 ? -1 : Number(state === 0 && lag === 5) });
  const report = compareVolatilityBlocks(train, later);
  assert.deepEqual(report.supported, [true, true, false]);
  assert.deepEqual(report.average.fixed.byState, [0, 0, 0]);
  assert.deepEqual(report.average.fitted.byState, [3, 0, 0]);
  assert.equal(report.average.conditional.meanEdgePercent, -10);
  assert.equal(report.average.aheadOfUnconditional, false);
  const underfunded = window({ from: "2035-01-01", mark: "2039-12-01", payoff: () => 0, unmatched: true });
  assert.equal(compareVolatilityBlocks(train, underfunded).average.conditional, null);
  assert.throws(() => compareVolatilityBlocks(train, { ...later, block: { ...later.block, from: train.block.mark } }), /settle before/);
});
