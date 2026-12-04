const assert = require("node:assert/strict");
const test = require("node:test");
const { replaySouthernSharedQueue } = require("../lib/qdii-southern-shared-queue");

const protocol = { waitSessions: 22, reservePercent: 50, purchaseFeeBps: 0 };
const policies = ["earliest", "fixed22"];
const rows = Array.from({ length: 50 }, (_, index) => ({
  index, date: new Date(Date.UTC(2030, 0, index + 1)).toISOString().slice(0, 10),
  nav: index === 23 ? 2 : 1, minOrderCents: 100, headroom: index === 22 ? 600 : 1000
}));
const deposits = [rows[0], rows[22]];

test("old and new extra lots cannot both spend the same remaining quota", () => {
  const result = replaySouthernSharedQueue({ rows, deposits, budgetCents: 1000, protocol, policies });
  assert.equal(result.principalCents, 2000);
  assert.equal(result.fullyMatched, true);
  assert.equal(result.policies.earliest.changedFillDays, 0);
  const wait = result.policies.fixed22;
  assert.equal(wait.daysOverbookedInIsolation, 1);
  assert.equal(wait.overbookedInIsolationCents, 400);
  assert.equal(wait.changedFillDays, 2);
  assert.equal(wait.queuedValueCents, 1800);
  assert.equal(wait.isolatedValueCents, 2000);
  assert.equal(wait.queuedEdgePercent, 0);
  assert.ok(wait.isolatedEdgePercent > 11);
});

test("pending cash remains in wealth but prevents equal-principal scoring", () => {
  const tight = rows.slice(0, 45).map((row) => ({ ...row, nav: 1, headroom: 100 }));
  const result = replaySouthernSharedQueue({ rows: tight, deposits, budgetCents: 1000, protocol, policies });
  assert.equal(result.policies.earliest.queuedInvestedCents, 2000);
  assert.equal(result.policies.fixed22.queuedInvestedCents, 1600);
  assert.equal(result.policies.fixed22.queuedValueCents, 2000);
  assert.equal(result.fullyMatched, false);
  assert.equal(result.policies.fixed22.queuedEdgePercent, null);
  assert.equal(result.policies.earliest.queuedEdgePercent, null);
});
