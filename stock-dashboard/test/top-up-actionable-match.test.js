const test = require("node:test");
const assert = require("node:assert/strict");
const { auditMatchedWaitDates, summarizeAssignments } = require("../lib/top-up-actionable-match");
const { priceSparseFriction } = require("../lib/top-up-day28-sparse-consensus");

test("matching counts distinct schedules without counting identical waits twice", () => {
  assert.deepEqual(summarizeAssignments([[1, 2], [3, null], [4, 5]], [2, 0]),
    { count: 3, sum: 16, min: 4, max: 7 });
  assert.deepEqual(summarizeAssignments([[1, 2], [3, null], [4, 5]], [1, 1]),
    { count: 4, sum: 25, min: 5, max: 8 });
  assert.equal(summarizeAssignments([[1, null], [1, null]], [1, 1]), null);
});

test("matching preserves fill changes, with a stricter exact-calendar control", () => {
  const lot = 80000, protocol = { reservePercent: 50, waitSessions: 22, purchaseFeeBps: 0 };
  const plan = ["2024-01", "2024-02", "2024-03", "2025-01"].flatMap((month, m) =>
    Array.from({ length: 12 }, (_, i) => ({
      i: m * 12 + i, deposit: i === 0, headroom: m === 2 ? 100000 : 20000, minOrderCents: 100,
      date: `${month}-${String(i + 1 + (m === 1 && i > 2 ? 1 : 0)).padStart(2, "0")}`,
      nav: i === 4 ? [0.8, 1.2, 0.5, 0.1][m] : 1
    })));
  const score = (lags) => priceSparseFriction(plan, lot, protocol, lags, false).netAt10BpsPercent;
  const lags = [3, 0, 0, 0], observedEdgePercent = score(lags);
  const r = auditMatchedWaitDates({ plan, lot, protocol, lags, observedEdgePercent });
  assert.equal(r.dealing.rearrangements, "2");
  assert.equal(r.dealing.swappableYears, 1);
  assert.ok(Math.abs(r.dealing.meanEdgePercent - (observedEdgePercent + score([0, 3, 0, 0])) / 2) < 1e-8);
  assert.ok(Math.abs(r.dealing.maxEdgePercent - observedEdgePercent) < 1e-8);
  assert.equal(r.calendar.rearrangements, "1");
  assert.equal(r.calendar.swappableYears, 0);
  assert.ok(Math.abs(r.calendar.observedMinusMeanPoints) < 1e-8);
  assert.throws(() => auditMatchedWaitDates({ plan, lot, protocol, lags, observedEdgePercent: 2 }), /reconcile/);
});
