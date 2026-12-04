const assert = require("node:assert/strict");
const { test } = require("node:test");
const { auditFundedPathRisk, markFundedPath } = require("../lib/top-up-five-day-path-risk");
const { auditFillFriction } = require("../lib/top-up-five-day-fill-friction");

test("later deposits do not reset an existing drawdown even when the raw balance rises", () => {
  const plan = [{ nav: 2, deposit: true }, { nav: 1, deposit: false }, { nav: 1, deposit: true }];
  const amounts = [100, 0, 100];
  const result = markFundedPath({ plan, amounts, basis: amounts, budgetCents: 100, feeBps: 0, movedFillBps: 0 });
  assert.deepEqual(result, { terminalValue: 150, maximumDrawdownPercent: 50, uninvestedCents: 0 });
});

test("pending cash is valued and the endpoint matches the separate moved-fill friction replay", () => {
  const rows = [2, 1, 2, 2].map((nav, index) => ({ nav, index, headroom: 1000 }));
  const input = { rows, deposits: [rows[0]], endIndex: 3, budgetCents: 1000,
    protocol: { reservePercent: 50, purchaseFeeBps: 0 }, strategies: { withRelative: [1], fixed: [1] } };
  const risk = auditFundedPathRisk(input), fees = auditFillFriction(input);
  assert.equal(risk.outcomes[0].earliestDrawdownPercent, 50);
  assert.equal(risk.outcomes[0].versusEarliest.withRelative.drawdownReductionPoints, 25);
  assert.equal(risk.outcomes[0].volatilityVersusFixed.terminalPoints, 0);
  const expected = fees.results.withRelative.edgeVsEarliest.find(({ bps }) => bps === 10).edgePercent;
  assert.ok(Math.abs(risk.outcomes[1].versusEarliest.withRelative.terminalPoints - expected) < 1e-9);
  assert.deepEqual(auditFundedPathRisk({ ...input, rows: rows.map((row) => ({ ...row, headroom: 1 })) }),
    { status: "unmatched_principal" });
});
