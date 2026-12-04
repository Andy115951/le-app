const assert = require("node:assert/strict");
const { test } = require("node:test");
const { auditFiveDayAccessStress } = require("../lib/top-up-five-day-access-stress");

const rowsFrom = (navs) => navs.map((nav, index) =>
  ({ nav, index, headroom: 1000, minOrderCents: 100, date: `2024-01-${String(index + 1).padStart(2, "0")}` }));
const audit = (rows, lags) => auditFiveDayAccessStress({ rows, deposits: [rows[0]], endIndex: rows.length - 1,
  budgetCents: 1000, protocol: { reservePercent: 50, purchaseFeeBps: 0 }, strategies: { wait: lags } });

test("a capacity mask affects both schedules without moving the original funding date", () => {
  const rows = rowsFrom([1, 2, 4, 1, 1, 1]);
  const span = audit(rows, [0]).bySpan[0];
  assert.equal(span.tested, 1);
  assert.equal(span.matched, 1);
  assert.deepEqual(span.accessOnly.worst, { start: rows[0].date, value: -50 });
  assert.equal(span.timing.wait.vsSameAccess.worst.value, 0);
  assert.deepEqual(span.timing.wait.vsNormalEarliest, span.accessOnly);
  assert.equal(span.timing.wait.cancelPendingWait.worst.value, 0);
});

test("a pending-wait cancellation can change fills even when the first missed date originally had none", () => {
  const rows = rowsFrom([1, 2, 4, 1, 1, 1]);
  const span = audit(rows, [3]).bySpan[0];
  assert.equal(span.tested, 4); // Two original fill dates and two intervening pending dates.
  assert.equal(span.unmatched, 0);
  const probe = span.timing.wait;
  assert.equal(probe.vsSameAccess.best.start, rows[0].date);
  assert.ok(probe.vsSameAccess.best.value > 49);
  assert.equal(probe.cancelPendingWait.positive, 0);
  assert.equal(probe.cancelPendingWait.worst.start, rows[1].date);
  assert.ok(probe.cancelPendingWait.worst.value < -37.5);
  assert.equal(probe.cancellationVsFixedPlan.negative, 2);
  assert.equal(probe.cancellationVsFixedPlan.positive, 0);
});

test("an outage that prevents equal principal from filling is counted but not priced", () => {
  const rows = rowsFrom([2, 2, 2]);
  const [one, three] = audit(rows, [2]).bySpan;
  assert.equal(one.tested, 3);
  assert.equal(one.unmatched, 1);
  assert.equal(three.tested, 1);
  assert.equal(three.matched, 0);
  assert.deepEqual(three.accessOnly, { positive: 0, negative: 0, worst: null, best: null });
});
