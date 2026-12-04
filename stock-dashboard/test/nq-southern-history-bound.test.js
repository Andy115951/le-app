const assert = require("node:assert/strict");
const test = require("node:test");
const { boundHistory, auditExecutionSizes } = require("../lib/nq-southern-history-bound");

const protocol = { budgetCents: 400, ordinaryCents: 1600, purchaseFeeBps: 0,
  waitSessions: 22, reservePercent: 50, minRelativeEdgePercent: 0.5 };

test("overlapping payout schedules deduplicate dates, while each shared queue preserves its own full budget", () => {
  const rows = Array.from({ length: 82 }, (_, i) => new Date(Date.UTC(2024, 4, i + 1))).filter((day) =>
    day.getUTCMonth() !== 4 || day.getUTCDate() >= 14).map((day, index, dates) => ({
    index, date: day.toISOString().slice(0, 10), deposit: index === 0 || day.getUTCMonth() !== dates[index - 1].getUTCMonth(),
    headroom: 400, minOrderCents: 100, nav: 100 + index % 3, bucket: "neither"
  }));
  const { all, earlier } = boundHistory(rows, protocol);
  assert.equal(all.allUniqueDates.pairedDates, 5);
  assert.equal(all.allUniqueDates.knownDecisions, 0);
  assert.equal(all.allUniqueDates.missingDecisions, 5);
  assert.deepEqual(all, earlier);
  for (const { isolatedLots, sharedQueue } of Object.values(all.byFundingSchedule)) {
    assert.equal(isolatedLots.pairedDates, 2);
    assert.equal(sharedQueue.principalCents, 800);
    assert.ok(sharedQueue.policies.allDatesBest.edgeVsEarliestPercent >= sharedQueue.policies.alwaysWait.edgeVsEarliestPercent);
    assert.equal(sharedQueue.policies.priorCloseDrop.waits, 0);
  }
});

test("size audit holds ordinary priority fixed and separates quota-neutral waits from changed fills", () => {
  const rows = Array.from({ length: 90 }, (_, index) => {
    const day = new Date(Date.UTC(2026, 0, index + 1));
    return { index, date: day.toISOString().slice(0, 10), deposit: day.getUTCDate() === 1,
      grossCents: 100000, minOrderCents: 100, nav: 100 + index % 3, bucket: "drop" };
  });
  const report = auditExecutionSizes(rows, protocol);
  assert.deepEqual(report.map(({ budgetCents }) => budgetCents), [400, 40000, 80000]);
  for (const { budgetCents, byCapacity } of report) {
    const capped = byCapacity.constant200.all[1], announced = byCapacity.announced.all[1];
    assert.equal(capped.principalCents, capped.lots * budgetCents);
    assert.equal(announced.principalCents, capped.principalCents);
    assert.equal(capped.alwaysWait.intendedWaitLots, capped.lots);
    assert.equal(capped.alwaysWait.changedFillLots, budgetCents === 400 ? capped.lots : 0);
    assert.equal(announced.alwaysWait.movedPrincipalCents, announced.principalCents / 2);
    if (budgetCents >= 40000) assert.equal(capped.allDatesBestEdgePercent, 0);
  }
});
