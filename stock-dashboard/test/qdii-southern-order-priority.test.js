const assert = require("node:assert/strict");
const test = require("node:test");
const { priorityOutcome, auditProtectedTrace, auditSouthernOrderPriority } = require("../lib/qdii-southern-order-priority");

const protocol = { budgetCents: 4000, ordinaryCents: 16000, reservePercent: 50, purchaseFeeBps: 0, waitSessions: 22 };

test("amount ordering does not guarantee ordinary priority and withholds ambiguous pairs", () => {
  assert.equal(priorityOutcome(16000, 4000, 20000), "both_fit");
  assert.equal(priorityOutcome(16000, 6500, 20000), "extra_at_risk");
  assert.equal(priorityOutcome(16000, 17000, 20000), "ordinary_at_risk");
  assert.equal(priorityOutcome(12000, 12000, 20000), "unresolved_tie");
  assert.throws(() => priorityOutcome(8000, 20001, 20000), /fit the cap individually/);
});

test("guarded fills retain ordinary allocation and extra principal without credit for overrunning cap", () => {
  const plan = [4000, 20000, 20000].map((headroom, i) => ({
    i, grossCents: 20000, headroom, nav: i === 0 ? 10 : 20, deposit: i === 0, minOrderCents: 100
  }));
  const large = { ...protocol, budgetCents: 40000 };
  const earliest = auditProtectedTrace(plan, [0], large);
  assert.equal(earliest.ordinaryAtRiskDays, 1);
  assert.equal(earliest.protectedClippedDays, 1);
  assert.equal(earliest.fullyDeployed, true);
  assert.equal(earliest.protectedTerminalFundCents, 44000);
  assert.deepEqual(auditProtectedTrace(plan, [1], large), earliest);
  const short = auditProtectedTrace(plan.slice(0, 1), [0], large);
  assert.equal(short.fullyDeployed, false);
  assert.equal(short.protectedTerminalFundCents, null);
  assert.throws(() => auditProtectedTrace([{ ...plan[0], grossCents: 30000 }], [0], large), /notice window/);
});

test("historical audit excludes pre-notice arrivals and preserves one funding calendar per comparison", () => {
  const rows = Array.from({ length: 100 }, (_, index) => {
    const day = new Date(Date.UTC(2026, 6, index + 1));
    const date = day.toISOString().slice(0, 10);
    return { index, date, deposit: day.getUTCDate() === 1, nav: 100 + index % 3,
      grossCents: date < "2026-07-21" ? 100000 : 20000, minOrderCents: 100 };
  });
  const { bySchedule } = auditSouthernOrderPriority(rows, protocol);
  assert.equal(bySchedule[1].fundedLots, 2);
  assert.equal(bySchedule[14].fundedLots, 2);
  assert.equal(bySchedule[28].fundedLots, 2);
  assert.equal(bySchedule[1].sizes[0].earliest.ordinaryAtRiskDays, 0);
  assert.equal(bySchedule[1].sizes[1].earliest.ordinaryAtRiskDays, 2);
  assert.equal(bySchedule[1].sizes[1].protectedWaitEdgePercent, 0);
});
