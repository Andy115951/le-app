const test = require("node:test");
const assert = require("node:assert/strict");
const { auditStageModelMix } = require("../lib/top-up-review-stage-model-mix");

const zero = "fixed:0:0:0:0";
const fixedMenu = [{ id: zero }, { id: "fixedWait" }];
const dailyMenu = [{ id: "earliest" }, { id: "refresh" }, { id: "unsettled" }];
const synthetic = () => ({ episode: "fictional", status: "matched",
  lanes: [-1, -1, 3, 3].map((value) => ({ [zero]: 0, fixedWait: value })),
  fillSignalPaths: [3, -1].map((value) => ({
    earliest: { edgePercent: 0, unsettledCents: 0 },
    refresh: { edgePercent: value, unsettledCents: 0 },
    unsettled: { edgePercent: null, unsettledCents: 1 }
  }))
});

test("a combined-rule certificate uses the same cutoff lane and can exceed the fixed menu", () => {
  const caseA = synthetic();
  const study = auditStageModelMix([caseA], { proxy: [caseA] }, fixedMenu, dailyMenu);
  assert.deepEqual(study.excludedAdaptiveRules, ["unsettled"]);
  assert.equal(study.fixed.noSkip.pooledHindsight.upperPercent, 0);
  const best = study.combined.noSkip.pooledHindsight;
  assert.ok(Math.abs(best.upperPercent - 1) < 1e-9);
  assert.ok(Math.abs(best.achievedPercent - best.upperPercent) < 1e-9);
  assert.ok(Math.abs(best.weights.fixedWait - 0.5) < 1e-9);
  assert.ok(Math.abs(best.weights.refresh - 0.5) < 1e-9);
  assert.equal(study.combined.oneRoundRestored.pooledHindsight.upperPercent, 0);
});

test("reject an input that cannot pair one daily execution with two stage snapshot lanes", () => {
  const caseA = synthetic();
  caseA.lanes.pop();
  assert.throws(() => auditStageModelMix([caseA], {}, fixedMenu, dailyMenu), /incompatible cutoff lanes/);
});
