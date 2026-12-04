const test = require("node:test");
const assert = require("node:assert/strict");
const { summarizeCutoffReliability } = require("../lib/top-up-cutoff-reliability-envelope");
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-12);

test("weigh by benchmark units and separate random, independent and targeted cancellation", () => {
  const rows = [{ mask: 0, baseline: 100, before: 1, randomCancel: 1, worstCancel: 1 },
    { mask: 1, baseline: 200, before: 1, randomCancel: 0, worstCancel: -1 }];
  const report = summarizeCutoffReliability(rows, 1);
  const half = report.byMissProbability["0.5"];
  const mid = half.expectedEdgePercent["0.5"];
  close(mid.randomOverRequestedWaits, 2 / 3);
  close(mid.worstWaitIndependentOccurrence, 1 / 3);
  close(mid.targetedOccurrenceAndWait, -1 / 3);
  close(half.breakEvenTargetedCancellation.probability, 0.375);
  close(half.arbitraryCutoffPathMixBreakEven, 0);
  close(report.minimumExpectedEdgeIfAlwaysWorstCancelAcrossMissCounts, -1);
  close(report.byMissProbability[0].expectedEdgePercent[1].targetedOccurrenceAndWait, 1);
});

test("break-even contamination uses excess units, not a mean of path percentages", () => {
  const rows = [{ mask: 0, baseline: 100, before: 1, randomCancel: -1, worstCancel: -1 },
    { mask: 1, baseline: 200, before: 1, randomCancel: 1, worstCancel: 1 }];
  const report = summarizeCutoffReliability(rows, 1);
  close(report.byMissProbability["0.5"].arbitraryCutoffPathMixBreakEven, 1 / 3);
  assert.equal(report.byMissProbability["0.5"].breakEvenTargetedCancellation.status, "not_reached_at_one_cancellation_per_path");
  assert.equal(summarizeCutoffReliability([rows[0], { mask: 1 }], 1).status, "unmatched_full_path_coverage");
  assert.throws(() => summarizeCutoffReliability([rows[0], rows[0]], 1), /exact mixed cutoff path/);
  assert.throws(() => summarizeCutoffReliability([rows[0], { ...rows[1], worstCancel: 2 }], 1), /worst-case cancellation/);
});
