const assert = require("node:assert/strict");
const { test } = require("node:test");
const { auditOpportunityCeiling } = require("../lib/top-up-five-day-opportunity-ceiling");

test("the nested menus separate releasing, canceling and choosing new months", () => {
  const rows = [1, 2, 2, 2, 2, 2, 1, 2, 1, 1, 1, 1, 1, 1].map((nav, index) => ({ nav, index, headroom: 1000 }));
  const input = { rows, deposits: [rows[0], rows[7]], endIndex: 13, budgetCents: 1000,
    protocol: { reservePercent: 50, purchaseFeeBps: 0 }, releases: [1, 0] };
  const r = auditOpportunityCeiling(input), zero = r.byCost[0], net = r.byCost[1];
  const close = (x, y) => assert.ok(Math.abs(x - y) < 1e-9);
  assert.equal(r.initialWaitMonths, 1);
  close(zero.ceilingsPercent.releaseOnly, -100 / 6);
  close(zero.observedPercent, zero.ceilingsPercent.releaseOnly);
  close(zero.ceilingsPercent.allowCancel, 0);
  close(zero.ceilingsPercent.allFundingMonths, 100 / 6);
  assert.equal(net.newWaitMonthsAtFullCeiling, 1);
  assert.ok(net.ceilingsPercent.allFundingMonths < zero.ceilingsPercent.allFundingMonths);
  const limited = rows.map((row) => ({ ...row, headroom: row.index < 7 ? 100 : 1000 }));
  assert.deepEqual(auditOpportunityCeiling({ ...input, rows: limited }), { status: "nonseparable_full_action_menu" });
});
