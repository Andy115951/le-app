const assert = require("node:assert/strict");
const test = require("node:test");
const { scoreMistakes, auditWaitSpanBound } = require("../lib/nq-wait-span-bound");
const { oneDayCeiling } = require("../lib/top-up-normalized-one-day-ceiling");

test("the worst mistake can be waiting on a losing day rather than missing the biggest gain", () => {
  const lots = [[100, 110], [100, 80], [100, 105]].map((values) => ({ values }));
  const score = (lags) => ({
    waits: lags.filter(Boolean).length,
    edgeVsEarliestPercent: (lags.reduce((sum, lag, i) => sum + lots[i].values[lag], 0) / 300 - 1) * 100
  });
  const result = scoreMistakes({ lots, score }, [0, 1], 0.5);
  assert.ok(Math.abs(result.oracle.edgeVsEarliestPercent - 5) < 1e-10);
  assert.ok(Math.abs(result.bounds[1].edgeVsEarliestPercent + 5 / 3) < 1e-10);
  assert.equal(result.maxMistakesClearing, 0);
  assert.equal(result.bounds[3].waits, 1);
});

test("longer choices reproduce the original one-day ceiling on the same shared queue", () => {
  const rows = Array.from({ length: 18 }, (_, i) => ({
    i, date: `2040-01-${String(i + 1).padStart(2, "0")}`,
    deposit: i === 0 || i === 9, headroom: 5000, minOrderCents: 100,
    nav: [1, 0.8, 0.85, 0.7, 1.1, 1.2, 0.9, 1, 1][i % 9]
  }));
  const active = [true, false], protocol = { budgetCents: 4000, reservePercent: 50,
    purchaseFeeBps: 0, minRelativeEdgePercent: 0.5 };
  const report = auditWaitSpanBound(rows, active, protocol);
  assert.equal(report.status, "priced");
  assert.deepEqual(report.fixedBinary[1].oracle, oneDayCeiling(rows, active, protocol).policies.allDatesBest);
  assert.ok(report.flexible.oracle.edgeVsEarliestPercent > report.fixedBinary[1].oracle.edgeVsEarliestPercent);
  const overlap = rows.map((row) => ({ ...row, deposit: row.i === 0 || row.i === 4 }));
  assert.equal(auditWaitSpanBound(overlap, active, protocol).status, "unproven_lot_independence");
});
