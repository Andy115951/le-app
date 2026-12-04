const test = require("node:test");
const assert = require("node:assert/strict");
const { markFundedRound, selectStageRisk, auditStageRisk } = require("../lib/top-up-review-stage-risk");

test("the marked path respects contribution timing, and counts cash plus NAV after moving buys", () => {
  const rows = [100, 80, 90, 100].map((nav) => ({ nav }));
  const arrivals = [{ index: 0 }, { index: 2 }];
  const baseFills = [100, 0, 100, 0], altFills = [50, 50, 100, 0];
  const base = markFundedRound(rows, arrivals, 100, 0, baseFills, baseFills, 10);
  const alt = markFundedRound(rows, arrivals, 100, 0, altFills, baseFills, 10);
  assert.ok(Math.abs(base.earlyWorst + 20) < 1e-8);
  assert.ok(alt.earlyWorst > base.earlyWorst);
  assert.ok(alt.value > base.value);
  assert.throws(() => markFundedRound(rows, arrivals, 100, 0, [150, 0, 50, 0], baseFills, 10), /future principal/);
});

test("a risk budget disallows worse full-window risk and cannot use the holdout to pick", () => {
  const baseline = "fixed:0:0";
  const keys = [baseline, "smallTradeoff", "hiddenLateLoss"];
  const make = (benefit) => ({ status: "matched",
    choices: { [baseline]: { weakest: 0 }, smallTradeoff: { weakest: -0.05 }, hiddenLateLoss: { weakest: 2 } },
    risk: { [baseline]: { earlyLoss: 0, fullLoss: 0 }, smallTradeoff: { earlyLoss: benefit, fullLoss: 0.25 },
      hiddenLateLoss: { earlyLoss: 5, fullLoss: -0.1 } } });
  const calibration = [make(1)];
  assert.equal(selectStageRisk([calibration], keys, 0).policy, baseline);
  assert.equal(selectStageRisk([calibration], keys, 0.1).policy, "smallTradeoff");
  const result = auditStageRisk(calibration, { ndx: [make(-1)] }, keys)[1];
  assert.equal(result.calibration.policy, "smallTradeoff");
  assert.equal(result.frozenHoldouts.ndx.earlyLossImprovementPoints, -1);
  assert.equal(result.pooledHindsight.policy, baseline);
});
