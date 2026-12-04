const test = require("node:test");
const assert = require("node:assert/strict");
const { priceTouchPaths, summarizeTouchPaths } = require("../lib/top-up-month-end-touch-cost");
const { priceSparseFriction } = require("../lib/top-up-day28-sparse-consensus");

const protocol = { reservePercent: 50, purchaseFeeBps: 20 };
const lot = 10000;
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, `${a} vs ${b}`);
const plan = (prices, ordinary = []) => prices.map((nav, i) => ({
  i, date: `2026-02-0${i + 1}`, headroom: i === 0 ? 5000 : 10000, nav, deposit: i === 0,
  grossCents: (i === 0 ? 5000 : 10000) + (ordinary.includes(i) ? 2000 : 0)
}));

test("Moving a fill can create a new purchase date without changing the number of fills", () => {
  const rows = plan([100, 100, 80, 90], [2]);
  const outcome = priceTouchPaths(rows, lot, protocol, [2], true);
  close(outcome.planned.netPercent, priceSparseFriction(rows, lot, protocol, [2]).netAt10BpsPercent);
  assert.equal(outcome.planned.extraFillDayChange, 0);
  assert.equal(outcome.planned.dates.newExtraFillDates.count, 1);
  assert.equal(outcome.planned.dates.newDatesWithoutOrdinaryFill.count, 0);
  close(outcome.planned.dates.newExtraFillDates.costSlopePointsPerCent, 0.0125);
  assert.equal(outcome.slips[1].dates.newDatesWithoutOrdinaryFill.count, 1);
});

test("Weighted cost and worst-path break-even use the correct denominators", () => {
  const scenario = (mask, baseline, netPercent, slope) => {
    const date = { count: 1, costSlopePointsPerCent: slope };
    return { mask, baseline, planned: { netPercent, extraFillDayChange: 1,
      dates: { newExtraFillDates: date, newDatesWithoutOrdinaryFill: date } }, slips: null };
  };
  const report = summarizeTouchPaths([scenario(0, 100, 1, 0.05), scenario(1, 300, 2, 0.05)], 1);
  const costs = report.planned.byTouchProxy.newExtraFillDates;
  close(costs.expectedBreakEvenCents, 30);
  close(costs.allPathsBreakEvenCents, 20);
  close(costs.byCents[10].weightedNetPercent, 1);
  assert.equal(costs.byCents[50].negativePaths, 2);
});

test("After pricing dates, the worst late alternative can differ from the zero-cost worst", () => {
  const row = (netPercent, slope) => {
    const dates = { count: Number(slope > 0), costSlopePointsPerCent: slope };
    return { netPercent, extraFillDayChange: 0, dates: { newExtraFillDates: dates, newDatesWithoutOrdinaryFill: dates } };
  };
  const planned = row(0.5, 0);
  const slips = [planned, row(0.8, 0.1)];
  const report = summarizeTouchPaths([0, 1].map((mask) => ({ mask, baseline: 100, planned, slips })), 1);
  close(report.upToOneLateRelease.byTouchProxy.newExtraFillDates.byCents[0].worstNetPercent, 0.5);
  close(report.upToOneLateRelease.byTouchProxy.newExtraFillDates.byCents[10].worstNetPercent, -0.2);
  close(report.upToOneLateRelease.byTouchProxy.newExtraFillDates.expectedBreakEvenCents, 8);
});

test("An unsettled late tail prevents pricing full coverage without losing planned results", () => {
  const path = priceTouchPaths(plan([100, 80]), lot, protocol, [1], true);
  const report = summarizeTouchPaths([0, 1].map((mask) => ({ mask, ...path })), 1);
  assert.equal(report.planned.fullyCoveredPaths, 2);
  assert.equal(report.upToOneLateRelease.fullyCoveredPaths, 0);
  assert.equal(report.upToOneLateRelease.byTouchProxy.newExtraFillDates.byCents[0], null);
});
