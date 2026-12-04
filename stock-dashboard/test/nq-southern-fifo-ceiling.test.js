const assert = require("node:assert/strict");
const test = require("node:test");
const { priceFifoWindow, solveFifoCorridor } = require("../lib/nq-southern-fifo-ceiling");
const { bestDelayedFills } = require("../lib/top-up-review-stage-delay-bound");

const protocol = { budgetCents: 200, reservePercent: 50, purchaseFeeBps: 0 };
const fixture = () => [100, 100, 100, 100, 200, 80].map((nav, i) => ({
  i, date: `2030-01-0${i + 1}`, nav, headroom: i === 1 ? 0 : 100,
  minOrderCents: 100, deposit: i === 0
}));

test("FIFO bounds are tied to actual earliest purchases rather than to the cash arrival clock", () => {
  const report = priceFifoWindow(fixture(), protocol);
  assert.equal(report.status, "exact_historical_not_a_rule");
  assert.equal(report.principalCents, 200);
  assert.equal(report.horizons[0].costs[0].edgePercent, 0);
  assert.equal(report.horizons[1].costs[0].edgePercent, 0);
  assert.equal(report.horizons[2].costs[0].edgePercent, 12.5);
  assert.equal(report.horizons[2].costs[0].witnessMovedCents, 100);
  assert.ok(report.horizons[2].costs[1].edgePercent < 12.5);
});

test("Unsettled earliest funding cannot be scored as a smaller deposit", () => {
  const rows = fixture().slice(0, 2);
  assert.deepEqual(priceFifoWindow(rows, protocol), { status: "unsettled_earliest", funded: 1, principalCents: 200, mark: rows[1].date });
  assert.equal(priceFifoWindow(rows.slice(1), protocol), null);
});

test("Closing a cash corridor at a single forced state preserves the unsegmented optimum", () => {
  const rows = Array.from({ length: 14 }, (_, i) => ({
    deposit: i === 0 || i === 4 || i === 9, headroom: i % 4 === 1 ? 0 : 200,
    minOrderCents: 100, nav: 80 + (i % 4) * 15
  }));
  const baseline = rows.map((_, i) => [0, 3, 4, 8, 10].includes(i) ? 100 : 0);
  for (const days of [1, 2, 5]) for (const premiumBps of [0, 10]) {
    const combined = solveFifoCorridor(rows, baseline, days, premiumBps);
    const direct = bestDelayedFills(rows, baseline, days, premiumBps);
    assert.ok(Math.abs(combined.edgePercent - direct.edgePercent) < 1e-10);
  }
});
