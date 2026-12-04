const test = require("node:test");
const assert = require("node:assert/strict");
const { simulateFillSignal } = require("../lib/top-up-review-stage-fill-signal");

const policy = { scope: "all", signal: "drop2", percent: 50 };
function fixtures(values, caps = []) {
  return values.map((previousReturnPercent, i) => ({
    date: `2001-01-0${i + 2}`, priorCloseDate: `2001-01-0${i + 1}`,
    nav: [10, 12, 8, 9][i], headroom: caps[i] ?? 9, minOrderCents: 3, previousReturnPercent
  }));
}

test("recheck a later fill without moving a receipt or using the future NAV", () => {
  const rows = fixtures([0, -3, 0]), baseline = [6, 6, 0], receipts = new Set([0]);
  const fill = simulateFillSignal(rows, baseline, receipts, policy, 10);
  assert.deepEqual(fill.amounts, [6, 3, 3]);
  assert.equal(fill.afterReceiptDays, 1);
  assert.ok(fill.edgePercent > 0);
  const repriced = simulateFillSignal(rows.map((row) => ({ ...row, nav: 100 - row.nav })),
    baseline, receipts, policy, 10);
  assert.deepEqual(repriced.amounts, fill.amounts);
  assert.ok(repriced.edgePercent < 0);
  assert.deepEqual(simulateFillSignal(rows, baseline, receipts, { ...policy, scope: "receipt" }, 10).amounts, baseline);
});

test("record a missed next-session deadline even if the original principal settles later", () => {
  const rows = fixtures([-2, -2, 0], [9, 2, 9]);
  const view = simulateFillSignal(rows, [6, 0, 0], new Set([0]), policy, 10);
  assert.deepEqual(view.amounts, [3, 0, 3]);
  assert.equal(view.overdueDays, 1);
  assert.equal(view.unsettledCents, 0);
  const short = simulateFillSignal(rows.slice(0, 2), [6, 0], new Set([0]), policy, 10);
  assert.equal(short.unsettledCents, 3);
  assert.equal(short.edgePercent, null);
});

test("reject same-date closes rather than let a retrospective signal drive a fill", () => {
  const rows = fixtures([-2, 0]);
  rows[0].priorCloseDate = rows[0].date;
  assert.throws(() => simulateFillSignal(rows, [6, 0], new Set([0]), policy, 10), /strictly earlier/);
});
