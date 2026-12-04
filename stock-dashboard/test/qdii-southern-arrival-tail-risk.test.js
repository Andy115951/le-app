const test = require("node:test");
const assert = require("node:assert/strict");
const { buildSouthernArrivalTailRisk } = require("../lib/qdii-southern-arrival-tail-risk");

function fixture() {
  return Array.from({ length: 20 }, (_, i) => {
    const date = new Date(Date.UTC(2030, i, 1)).toISOString().slice(0, 10);
    const worst = i === 18 ? 10 : i === 19 ? 8 : 1;
    const early = i === 0 ? 3 : 1;
    const risk = { earlyLossPercent: early, principalLossPercent: worst };
    return { day: { date }, outcomes: {
      earliest: { risk, trace: [100, 0], lag: 0, valueCents: 100,
        openOnlyRisk: { earlyLossPercent: early, principalLossPercent: worst === 10 ? 9 : worst } },
      wait: { risk: { earlyLossPercent: early - 0.5, principalLossPercent: worst - (worst === 10 ? 3 : 1) },
        trace: [50, 50], lag: 1, valueCents: worst > 1 ? 102 : 99 }
    } };
  });
}

test("Southern tail keeps the same arrival windows across arms, and drops entire months for sensitivity", () => {
  const report = buildSouthernArrivalTailRisk(fixture(), ["earliest", "wait"]);
  assert.equal(report.principalLossPercent.tailArrivals, 2);
  assert.equal(report.principalLossPercent.distinctTailArrivalMonths, 2);
  assert.equal(report.principalLossPercent.meanEarliestTailLossPercent, 9);
  assert.equal(report.principalLossPercent.meanEarliestLossOnSameTailOpenOnlyPercent, 8.5);
  assert.equal(report.principalLossPercent.extraLossRevealedArrivals, 1);
  const outcome = report.principalLossPercent.policies.wait;
  assert.equal(outcome.meanLossReductionPoints, 2);
  assert.equal(outcome.worstOmitArrivalMonthLossReductionPoints, 1);
  assert.ok(Math.abs(outcome.meanTerminalEdgePercent - 2) < 1e-9);
  assert.ok(Math.abs(outcome.outsideBaselineTailMeanTerminalEdgePercent + 1) < 1e-9);
  assert.equal(outcome.changedFillsInTail, 2);
  assert.equal(outcome.winsBoth, 2);
  assert.equal(report.earlyLossPercent.meanEarliestTailLossPercent, 2);
});

test("Southern tail marks must include every ordinary dealing-day mark", () => {
  const rows = fixture();
  rows[0].outcomes.earliest.openOnlyRisk.earlyLossPercent = 6;
  assert.throws(() => buildSouthernArrivalTailRisk(rows, ["earliest", "wait"]), /Open-only risk/);
});
