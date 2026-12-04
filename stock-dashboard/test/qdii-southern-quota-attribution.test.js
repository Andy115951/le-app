const assert = require("node:assert/strict");
const test = require("node:test");
const { edgeComponents, quotaAttribution, rotateObservedLags } = require("../lib/qdii-southern-quota-attribution");

function scores(base, result, unbounded, signal, lag = 0) {
  const arm = (valueCents, lag = 0) => ({ valueCents, lag, investedCents: 1000, trace: [1000] });
  return { announced: { outcomes: { earliest: arm(base), dual3: arm(result, lag) } },
    uncapped: { outcomes: { earliest: arm(unbounded), dual3: arm(signal, lag) } } };
}

test("a positive capped result can come from the baseline being hurt more, even with adverse uncapped timing", () => {
  assert.deepEqual(edgeComponents(scores(960, 970, 1000, 980), "dual3"), {
    timingWithoutQuotaPoints: -2, quotaOnCandidatePoints: -1, quotaOnEarliestPoints: -4,
    quotaInteractionPoints: 3, totalCommonBasePoints: 1
  });
  assert.throws(() => edgeComponents(scores(960, 970, 0, 980), "dual3"), /positive common baseline/);
});

test("attribution separates windows spanning a capacity change and exposes sign changes on omission", () => {
  const rows = [
    { scheduled: "2040-01-01", date: "2040-01-02", mark: "2040-02-01", scores: scores(960, 970, 1000, 980) },
    { scheduled: "2040-02-01", date: "2040-02-01", mark: "2040-03-01", scores: scores(970, 960, 1000, 980) },
    { scheduled: "2040-03-01", date: "2040-03-01", mark: "2040-04-01", scores: scores(980, 985, 1000, 980) }
  ];
  const result = quotaAttribution(rows, "dual3", "2040-02-15");
  assert.deepEqual(Object.values(result.cohorts).map(({ lots }) => lots), [1, 1, 1]);
  assert.deepEqual(result.leaveOneLotOutRangePoints, [-0.25, 0.75]);
  assert.equal(quotaAttribution(rows.slice(0, 1), "dual3", "2040-02-15").leaveOneLotOutRangePoints, null);
});

test("rotation preserves the exact lag distribution, removes duplicate controls and rejects unequal deployed cash", () => {
  const rows = [1, 2, 1, 2].map((lag, i) => ({ i, scores: scores(1000, 1010, 1000, 1010, lag) }));
  const replayed = [];
  const result = rotateObservedLags(rows, "dual3", ({ i }, lag) => {
    replayed.push([i, lag]);
    return { investedCents: 1000, valueCents: 1000, trace: [0, 1000] };
  });
  assert.deepEqual(replayed, [[0, 2], [1, 1], [2, 2], [3, 1]]);
  assert.equal(result.controlCount, 1);
  assert.ok(Math.abs(result.incrementalSignalPoints - 1) < 1e-12);
  assert.equal(result.observedFillDays, 0);
  assert.equal(result.meanBlindFillDays, 1);
  const missing = rotateObservedLags(rows, "dual3", () => ({ investedCents: 999 }));
  assert.equal(missing.unavailableControls, 1);
  assert.equal(missing.incrementalSignalPoints, null);
  assert.equal(rotateObservedLags(rows.slice(0, 1), "dual3", () => ({})), null);
});
