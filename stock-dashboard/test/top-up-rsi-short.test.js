const assert = require("node:assert/strict");
const test = require("node:test");
const { wilderRsi, attachKnownRsi, replayRsiQueue, summarizeRsiLots } = require("../lib/top-up-rsi-short");
const model = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const series = (prices) => prices.map((adjustedClose, i) => ({
  adjustedClose, date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10)
}));

test("RSI first settles at the 14th difference and smooths later changes without peeking", () => {
  const market = series([...Array.from({ length: 15 }, (_, i) => 100 + (i % 2)), 114]);
  const levels = wilderRsi(market);
  assert.ok(levels.slice(0, 14).every((value) => value === null));
  assert.equal(levels[14], 50);
  assert.ok(Math.abs(levels[15] - 100 * 20.5 / 27) < 1e-10);
  assert.equal(wilderRsi(series(Array(15).fill(100)))[14], 50);
  assert.equal(wilderRsi(series(Array.from({ length: 15 }, (_, i) => 100 + i)))[14], 100);
  assert.equal(wilderRsi(series(Array.from({ length: 15 }, (_, i) => 100 - i)))[14], 0);
});

test("funding uses the close before the China date even with a later close in the input", () => {
  const market = series([...Array.from({ length: 15 }, (_, i) => 100 - i), 1000, 1000]);
  const before = attachKnownRsi([{ date: market[15].date }, { date: market[16].date }], market);
  assert.equal(before[0].priorCloseDate, market[14].date);
  assert.equal(before[0].rsi, 0);
  assert.ok(before[1].rsi > 70);
  assert.deepEqual(before[0], attachKnownRsi([{ date: market[15].date }], market.slice(0, 15))[0]);
});

test("the common mark compares equal monthly principal and withholds scores for a blocked queue", () => {
  const rows = [10, 8, 10, 20, 10].map((nav, index) => ({
    nav, index, date: `2030-01-0${index + 1}`, netCapacityCents: 10000, minOrderCents: 100
  }));
  const lots = [{ index: 0, end: 2, rsi: 72, bucket: "neither" }, { index: 2, end: 4, rsi: 25, bucket: "drop" }];
  const scored = replayRsiQueue(rows, lots, model);
  assert.equal(scored.principal, 2 * model.budgetCents);
  assert.equal(scored.terminalMark, rows[4].date);
  assert.equal(scored.policies.highRsi.edgeVsEarliestPercent, 6.25);
  assert.equal(scored.policies.lowRsi.edgeVsEarliestPercent, -12.5);
  assert.equal(scored.policies.fixedOne.edgeVsEarliestPercent, -6.25);
  assert.equal(scored.policies.highRsi.changedFillDays, 2);
  rows.forEach((row) => { row.netCapacityCents = 100; });
  const pending = replayRsiQueue(rows, lots, model);
  assert.equal(pending.matched, false);
  assert.equal(pending.policies.highRsi.edgeVsEarliestPercent, null);
});

test("omitting a trigger changes its timing rather than dropping its principal or shifting the mark", () => {
  const { policies } = summarizeRsiLots([
    { date: "2030-01-02", rsi: 70, fixedEdgePercent: 2 },
    { date: "2030-02-02", rsi: 71, fixedEdgePercent: -1 },
    { date: "2030-03-02", rsi: 55, fixedEdgePercent: 2 },
    { date: "2030-04-02", rsi: 72, fixedEdgePercent: null }
  ]);
  const score = policies.highRsi;
  assert.equal(score.meanEdgeVsEarliestPercent, 1 / 3);
  assert.deepEqual(score.omitOneTriggerRangePercent, [-1 / 3, 2 / 3]);
  assert.deepEqual(score.triggerDates, ["2030-01-02", "2030-02-02"]);
});
