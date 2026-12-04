const assert = require("node:assert/strict");
const { test } = require("node:test");
const { auditFillFriction, crossing, frictionCurve } = require("../lib/top-up-five-day-fill-friction");

test("exact crossing handles both directions and no finite crossing", () => {
  const a = { rawValue: 1001, movedValue: 500 }, b = { rawValue: 1000, movedValue: 0 };
  const lead = crossing(a, b);
  assert.equal(lead.direction, "loses_lead");
  assert.ok(Math.abs(frictionCurve(a, lead.breakEvenBps) - frictionCurve(b, lead.breakEvenBps)) < 1e-8);
  assert.equal(crossing(b, a).direction, "overtakes");
  assert.deepEqual(crossing({ ...a, movedValue: 1 }, b), { breakEvenBps: null, direction: "no_finite_crossing" });
});

test("charge only net moved principal once and value it at its actual release price", () => {
  const rows = [1, 0.5, 1, 1].map((nav, index) => ({ index, nav, headroom: 1000 }));
  const input = { rows, deposits: [rows[0]], endIndex: 3, budgetCents: 1000,
    protocol: { reservePercent: 50, purchaseFeeBps: 0 }, strategies: { price: [0], withRelative: [1], fixed: [1] } };
  const result = auditFillFriction(input);
  const arm = result.results.withRelative;
  assert.equal(arm.movedPrincipalPercent, 50);
  assert.equal(arm.crossingVsEarliest.breakEvenBps, 10000);
  assert.equal(arm.edgeVsEarliest[0].edgePercent, 50);
  assert.equal(result.relativeAgainst.fixed.edgePoints[3].points, 0);
  assert.ok(arm.edgeVsEarliest[3].edgePercent < 50);
  const low = rows.map((r) => ({ ...r, headroom: 100 }));
  assert.deepEqual(auditFillFriction({ ...input, rows: low }), { status: "unmatched_principal" });
});
