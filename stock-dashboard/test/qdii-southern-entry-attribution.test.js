const test = require("node:test");
const assert = require("node:assert/strict");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const { evaluateShadowHorizon } = require("../lib/qdii-forward-shadow");
const { pairedTimingEffects, annotateLocalEntry, summarizeEntryAttribution } = require("../lib/qdii-southern-entry-attribution");

const close = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-10);

test("timing and deployment components reconcile exactly when invested amounts differ or one arm buys nothing", () => {
  const earliest = { investedCents: 80, unspentCashCents: 20, valueCents: 140 };
  const candidate = { investedCents: 60, unspentCashCents: 40, valueCents: 97 };
  const result = pairedTimingEffects(earliest, candidate, 3);
  assert.equal(result.matchedInvestedCents, 60);
  close(result.earliestEffectiveNav, 2);
  close(result.candidateEffectiveNav, 3 / 0.95);
  close(result.timingEdgePercent, -33 / 140 * 100);
  close(result.deploymentEdgePercent, -10 / 140 * 100);
  const idle = pairedTimingEffects(earliest, { investedCents: 0, unspentCashCents: 100, valueCents: 100 }, 3);
  assert.equal(idle.timingEdgePercent, 0);
  assert.equal(idle.candidateEffectiveNav, null);
  close(idle.deploymentEdgePercent, -40 / 140 * 100);
});

function days(hit) {
  return Array.from({ length: 23 }, (_, index) => ({ index, date: `synthetic-${index}`, deposit: index === 0,
    priorClose: index === hit ? 96 : 100, nav: index === hit ? 1 : 2 + index / 100,
    netCapacityCents: 4000, minOrderCents: 200 }));
}

test("earlier Nasdaq signals and the early-deadline experiment share the original final NAV", () => {
  const run = days(3);
  const outcomes = evaluateShadowHorizon(run, protocol, 1).outcomes;
  const row = annotateLocalEntry(run, outcomes, protocol);
  assert.equal(row.releaseReason, "early_signal");
  assert.equal(row.releaseDate, "synthetic-3");
  assert.equal(row.lowerEffectiveEntryNav, true);
  assert.ok(row.shorterWait.signalVsFixedPercent > 0);
  close(row.shorterWait.signalVsEarliestPercent, (outcomes.localDip3.valueCents / outcomes.earliest.valueCents - 1) * 100);
});

test("a threshold found on the deadline is not an early signal", () => {
  const run = days(22);
  const row = annotateLocalEntry(run, evaluateShadowHorizon(run, protocol, 1).outcomes, protocol);
  assert.equal(row.releaseReason, "deadline");
  assert.equal(row.shorterWait.releasedEarly, false);
  assert.equal(row.shorterWait.signalVsFixedPercent, 0);
});

test("break-even win rate accounts for unequal amounts won or lost instead of assuming 50 percent", () => {
  const template = { releaseReason: "early_signal", localEdgeVsFixedPercent: 0, timingEdgePercent: 0,
    deploymentEdgePercent: 0, shorterWait: { releasedEarly: false, equalDeployment: true,
      fixedVsEarliestPercent: 0, signalVsEarliestPercent: 0, signalVsFixedPercent: 0 } };
  const r = summarizeEntryAttribution([1, 1, -3, 0].map((localEdgePercent, i) => ({
    localEdgePercent, attribution: { ...template, releaseReason: i < 2 ? "early_signal" : "deadline" }
  })));
  assert.equal(r.observedNonTieWinPercent, 66.666667);
  assert.equal(r.breakEvenNonTieWinPercent, 75);
  assert.equal(r.byRelease.early_signal.contributionToAllMeanPoints, 0.5);
  assert.equal(r.byRelease.deadline.contributionToAllMeanPoints, -0.75);
});
