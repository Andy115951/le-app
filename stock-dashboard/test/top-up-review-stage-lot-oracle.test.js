const assert = require("node:assert/strict");
const { test } = require("node:test");
const { maxFifoDelay, auditLotOracle, queueOpportunity, traceTimelySplit } = require("../lib/top-up-review-stage-lot-oracle");
const { stageFillSignalPaths } = require("../lib/top-up-review-stage-fill-signal");

test("FIFO matching sees delayed individual cents even when early and late orders overlap", () => {
  assert.equal(maxFifoDelay([100, 100, 0, 0], [50, 50, 50, 50]), 2);
  assert.equal(maxFifoDelay([100, 0, 100], [50, 50, 100]), 1);
  assert.equal(maxFifoDelay([100, 100, 0], [100, 100, 0]), 0);
  assert.throws(() => maxFifoDelay([0, 100], [50, 50]), /cannot advance/);
  assert.throws(() => maxFifoDelay([100], [90]), /same dated principal/);
});

test("the one-opening oracle reuses dated cutoffs and dominates eligible locked orders", () => {
  const rows = [2, 2, 1, 2, 2].map((nav, i) =>
    ({ date: `2029-01-0${i + 1}`, nav, headroom: 100, minOrderCents: 1 }));
  const reviews = [{ index: 1, level: 15 }];
  const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
  const rules = ["all:rise2:90", "all:rise2:90:usdUp:21"];
  const fills = stageFillSignalPaths(rows, reviews, 4, 100, protocol, 10, [
    { id: "earliest", percent: 0, keepTrace: true },
    ...rules.map((id) => ({ id, percent: 90, signal: "blind", scope: "all", keepTrace: true }))
  ]);
  const cases = [{ status: "matched", episode: "example", entries: [rows[1].date], mark: rows[4].date, stages: [15],
    fillSignalPaths: fills, laneBaselineUnits: [50, 50, 100, 100] }];
  const result = auditLotOracle({ fund: { rows, cases } }, 100, protocol, 10).fund;
  assert.ok(result.oracle[0].percent > result.locked[rules[0]].outcomes[0].percent);
  assert.equal(result.oracle[2].percent, 0);
  assert.equal(result.oracle[0].oneRoundRestoredPercent, 0);
  assert.equal(result.locked[rules[0]].pathsDelayedBeyondOne, 0);
  assert.equal(result.queueOpportunity.paths, 2);
  assert.equal(result.queueOpportunity.maxForcedDelay, 0);
  assert.deepEqual(result.queueOpportunity.capped, result.queueOpportunity.uncapped);
  assert.equal(result.timelyReceiptSplit.changedPaths, 1);
  assert.equal(result.timelyReceiptSplit.outcomes[1].percent, 0);
  assert.equal(result.timelyReceiptSplit.byStage[15].changedPaths, 1);
  assert.equal(result.timelyReceiptSplit.byStage[20].originalReceipts, 0);
  assert.equal(result.timelyReceiptSplit.byStage[20].outcomes[0].percent, 0);
});

test("an already staggered cap can leave a blind split with exactly the earliest fills", () => {
  const span = [2, 1, 2].map((nav, i) =>
    ({ date: `2029-01-0${i + 1}`, nav, headroom: 100, minOrderCents: 1 }));
  const result = queueOpportunity({ span, baseline: [100, 100, 0], receiptIndices: [0] }, 200,
    { reservePercent: 25 }, 10, 0);
  assert.equal(result.forcedMeanDelay, 0.5);
  assert.equal(result.forcedMaxDelay, 1);
  assert.equal(result.quotaOnlyPercent, 50);
  assert.deepEqual(result.cappedBlind, {
    edgePercent: 0, sameFills: true, movedPrincipalPercent: 0, skippedFirstReceiptFill: false
  });
  assert.equal(result.uncappedBlind.sameFills, false);
  assert.ok(Math.abs(result.uncappedBlind.edgePercent - 49.9000999) < 1e-7);
  assert.ok(result.uncappedOracle > result.uncappedBlind.edgePercent);
});

test("the minimum can turn an intended half wait into moving the entire receipt", () => {
  const span = [1, 2, 2].map((nav, i) =>
    ({ date: `2029-01-0${i + 1}`, nav, headroom: 200, minOrderCents: 75 }));
  const result = queueOpportunity({ span, baseline: [100, 0, 0], receiptIndices: [0] }, 100,
    { reservePercent: 25 }, 10, 0);
  assert.equal(result.forcedMaxDelay, 0);
  assert.equal(result.cappedBlind.skippedFirstReceiptFill, true);
  assert.equal(result.cappedBlind.movedPrincipalPercent, 100);
  assert.ok(result.cappedBlind.edgePercent < -50);
});

test("the timely gate only acts on the receipt whose own cutoff was missed", () => {
  const span = Array.from({ length: 5 }, (_, i) => ({
    date: `2029-01-0${i + 1}`, nav: 1, headroom: 200, minOrderCents: 1
  }));
  const scheduled = [span[0].date, span[2].date];
  const plan = (receiptIndices, original = scheduled, mask) => {
    const start = receiptIndices[0];
    return traceTimelySplit({ span: span.slice(start), receiptIndices: receiptIndices.map((i) => i - start) },
      original, 100, {}, mask);
  };
  assert.deepEqual(plan([0, 2]).amounts, [50, 50, 50, 50, 0]);
  assert.deepEqual(plan([0, 3]).amounts, [50, 50, 0, 100, 0]);
  assert.deepEqual(plan([1, 1], [span[0].date, span[1].date]).amounts, [150, 50, 0, 0]);
  assert.deepEqual(plan([1, 3]).amounts, [100, 0, 100, 0]);
  assert.deepEqual(plan([0, 2], scheduled, [true, false]).amounts, [50, 50, 100, 0, 0]);
  assert.deepEqual(plan([0, 2], scheduled, [false, true]).amounts, [100, 0, 50, 50, 0]);
  assert.equal(plan([0, 2], scheduled, [false, true]).invested, 200);
  assert.throws(() => plan([0, 2], scheduled, [true]), /original dealing date/);
  assert.equal(plan([0, 3]).invested, 200);
  assert.throws(() => plan([0, 1]), /before its original dealing date/);
});
