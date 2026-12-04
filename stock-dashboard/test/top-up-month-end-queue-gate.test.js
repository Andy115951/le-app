const test = require("node:test");
const assert = require("node:assert/strict");
const { earliestReceiptHeadroom, queueGatedLags, startQueueGateAudit } = require("../lib/top-up-month-end-queue-gate");

const terms = { reservePercent: 50, purchaseFeeBps: 0 };
const lot = 10000;
const rows = (capacities, starts, minimum = 100) => capacities.map((headroom, i) => ({
  i, date: `2026-03-0${i + 1}`, deposit: starts.includes(i), headroom, grossCents: headroom,
  minOrderCents: minimum, nav: 100 - 7 * i
}));

test("The benchmark reserves headroom for older receipts using only daily information up to the current order", () => {
  const sample = rows([2000, 5000, 30000, 6000, 30000], [0, 1, 3]);
  assert.deepEqual(earliestReceiptHeadroom(sample, lot).map(({ available }) => available), [2000, 0, 6000]);
  const changedFuture = sample.map((row, i) => i >= 2 ? { ...row, headroom: 0 } : row);
  assert.deepEqual(earliestReceiptHeadroom(changedFuture, lot).slice(0, 2),
    earliestReceiptHeadroom(sample, lot).slice(0, 2));
});

test("Only a partial executable budget qualifies and a redundant one-day trigger is omitted", () => {
  const sample = rows([12000, 30000, 5000, 30000, 8000, 30000, 8000, 30000], [0, 2, 4, 6]);
  assert.deepEqual(queueGatedLags(sample, lot, terms, [2, 4, 5, 0]), {
    original: [2, 4, 5, 0], oneSession: [1, 1, 1, 0], queueGatedOriginal: [0, 4, 5, 0],
    queueGatedOneSession: [0, 0, 1, 0], queueGatedBlindOneSession: [0, 0, 1, 1]
  });
  const highMinimum = rows([8000, 20000, 20000], [0], 6000);
  assert.deepEqual(queueGatedLags(highMinimum, lot, terms, [4]).queueGatedOneSession, [1]);
  assert.deepEqual(queueGatedLags(highMinimum, lot, terms, [0]).queueGatedOneSession, [0]);
});

test("When there is no quota queue, gating degenerates to earliest without an extra transaction", () => {
  const sample = rows([10000, 10000, 10000, 10000], [0]);
  const reporter = startQueueGateAudit(1);
  reporter.add(0, sample, lot, terms, [2]);
  reporter.add(1, sample, lot, terms, [2]);
  const stats = reporter.report();
  assert.ok(stats.original.planned.byTouchProxy.newExtraFillDates.byCents[0].weightedNetPercent > 0);
  for (const key of ["queueGatedOriginal", "queueGatedOneSession", "queueGatedBlindOneSession"]) {
    const result = stats[key];
    assert.equal(result.noWaitPaths, 2);
    assert.equal(result.pathsWithChangedFills, 0);
    assert.deepEqual(result.planned.byTouchProxy.newExtraFillDates.addedDates, [0, 0]);
    assert.equal(result.upToOneLateRelease.byTouchProxy.newExtraFillDates.byCents[0].weightedNetPercent, 0);
  }
});
