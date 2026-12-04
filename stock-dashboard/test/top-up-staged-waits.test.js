const assert = require("node:assert/strict");
const test = require("node:test");
const { auditStagedWaits, stagedTrace, SCHEDULES } = require("../lib/top-up-staged-waits");

test("a dip advances only the unfunded schedule offsets and preserves earlier due clips", () => {
  const closes = [100, ...Array(6).fill(99), 98.1, 98, ...Array(11).fill(96)];
  assert.deepEqual(SCHEDULES.weeklyAccelerated(closes, 0), [0, 5, 8, 8, 8]);
  assert.deepEqual(SCHEDULES.weeklyAccelerated(Array(21).fill(100), 0), [0, 5, 10, 15, 20]);
});

test("small clips pool in the funded shared queue without exceeding minimum, capacity or principal", () => {
  const rows = [10, 4, 4, 6, 10, 10].map((headroom) => ({ nav: 100, headroom, minOrderCents: 5 }));
  const trace = stagedTrace(rows, [0, 1], 5, 11, () => [0, 1, 2]);
  assert.deepEqual(trace.fills, [0, 0, 0, 6, 10, 6]);
  assert.equal(trace.invested, 22);
  assert.equal(trace.markValue, 22);
  assert.equal(stagedTrace(rows, [0, 1], 4, 11, () => [0, 1, 2]).invested, 16);
  assert.throws(() => stagedTrace(rows, [0], 5, 11, () => [0, 6]), /by settlement/);
});

test("short histories cannot produce a five-year score and unsettled arms never count as ties", () => {
  const market = Array.from({ length: 530 }, (_, i) => ({ date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10),
    adjustedClose: 100 }));
  const rows = market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose, headroom: 0, minOrderCents: 100 }));
  const { horizonReports: [one, five] } = auditStagedWaits({ rows, market, from: "2030-02-01", horizons: [12, 60] });
  assert.ok(one.windows.length > 0);
  assert.equal(one.rolling.daily.scored, 0);
  assert.equal(one.rolling.daily.meanEdgePercent, null);
  assert.equal(one.rolling.daily.unmatched, one.windows.length);
  assert.equal(five.windows.length, 0);
});
