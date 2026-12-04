const assert = require("node:assert/strict");
const { test } = require("node:test");
const { optimizeTarget, auditRobustCeiling } = require("../lib/top-up-five-day-robust-ceiling");

function bruteForce(lots, ratio, maxWaits, lags = []) {
  if (lags.filter(Boolean).length > maxWaits) return -Infinity;
  if (lags.length < lots.length) return Math.max(...[0, 1, 2, 3, 4, 5]
    .map((lag) => bruteForce(lots, ratio, maxWaits, [...lags, lag])));
  const v = ({ base, deltas }, lag) => deltas[lag] - ratio * base;
  const baseline = lots.map((lot, i) => v(lot, lags[i]));
  const sum = baseline.reduce((a, b) => a + b, 0);
  return Math.min(sum, ...lots.flatMap(({ outages }, i) => outages.map((s) => sum - baseline[i] + v(s, lags[i]))));
}

test("maximin threshold search matches exhaustive plans under changing denominators and a wait limit", () => {
  let seed = 17;
  const random = (n) => { seed = (Math.imul(1664525, seed) + 1013904223) >>> 0; return (seed >>> 16) % n; };
  for (let i = 0; i < 40; i++) {
    const situation = () => ({ base: 900 + random(200), deltas: [0, ...Array.from({ length: 5 }, () => random(60) - 30)] });
    const lots = Array.from({ length: 3 }, () => ({ ...situation(), outages: [situation(), situation(), situation()] }));
    for (const cap of [0, 1, 2, 3]) for (const ratio of [-0.0025, 0, 0.005]) {
      const result = optimizeTarget(lots, ratio, cap);
      assert.ok(result.lags.filter(Boolean).length <= cap);
      assert.ok(Math.abs(result.slack - bruteForce(lots, ratio, cap)) < 1e-8);
    }
  }
});

function fixture(navs) {
  const rows = navs.map((nav, index) => ({ nav, index, headroom: 1000, minOrderCents: 100,
    date: `2024-01-${String(index + 1).padStart(2, "0")}` }));
  return { rows, deposits: [rows[0]], endIndex: rows.length - 1, budgetCents: 1000,
    protocol: { reservePercent: 50, purchaseFeeBps: 0, minRelativeEdgePercent: 0.5 } };
}

test("full replay verifies an attractive delay that survives one outage day but not three", () => {
  const plan = fixture([2, 2, 1, 1, 1, 1, 1, 1, 1]);
  const [none, one, three] = auditRobustCeiling(plan);
  const expected = 50 - 100 * 10 / 10010;
  assert.ok(Math.abs(none.menus.allMonths.ceilingPercent - expected) < 1e-8);
  assert.ok(Math.abs(one.menus.threeWaits.ceilingPercent - expected) < 1e-8);
  assert.equal(one.menus.threeWaits.meetsIllustrativeEdge, true);
  assert.equal(one.minWaitsAtIllustrativeEdge, 1);
  assert.equal(three.menus.allMonths.ceilingPercent, 0);
  assert.equal(three.menus.allMonths.meetsIllustrativeEdge, false);
  assert.equal(three.minWaitsAtIllustrativeEdge, null);
  assert.deepEqual(auditRobustCeiling(plan, { onlyThreshold: true }).map(({ menus }) => menus.allMonths.meetsIllustrativeEdge), [true, true, false]);
});

test("does not give an exact bound if a choice under an outage can carry cash beyond the common mark", () => {
  const [none, one, three] = auditRobustCeiling(fixture([2, 1, 1, 1, 1, 1]));
  assert.equal(none.status, "local_outage_historical_ceiling");
  assert.equal(one.status, "nonseparable_under_outage");
  assert.equal(three.status, "nonseparable_under_outage");
});

test("reversion keeps funded cash and can remove the only winning wait under shared outage stress", () => {
  const plan = fixture([2, 2, 1, 1, 1, 1, 1, 1, 1]);
  const [, one] = auditRobustCeiling(plan,
    { onlyThreshold: true, fixedPlans: { model: [2] }, revertOnce: ["model"] });
  assert.ok(one.fixed.model.worstPercent > 49);
  assert.equal(one.fixed.model.worstAfterReversionPercent, 0);
});
