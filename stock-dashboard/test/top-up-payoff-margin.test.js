const test = require("node:test");
const assert = require("node:assert/strict");
const { chooseCalibratedMargins, summarizeMargin } = require("../lib/top-up-payoff-margin");
const { replayMarginCalibration } = require("../lib/top-up-entry-payoff");

const samples = (outcome, predicted = 0.11) => [1, 4, 7, 10].flatMap((month, q) =>
  Array.from({ length: 4 }, (_, i) => ({ date: `2030-${String(month).padStart(2, "0")}-0${i + 1}`,
    predicted, realized: outcome(q, i) })));

test("calibration includes earliest, favors a higher equal edge, and rejects a one-quarter win", () => {
  const even = chooseCalibratedMargins(samples(() => 0.15));
  assert.equal(even.meanMargin, 0.10);
  assert.equal(even.quarterRobustMargin, 0.10);
  const fragile = chooseCalibratedMargins(samples((q) => q === 0 ? 0.65 : -0.1));
  assert.equal(fragile.meanMargin, 0.10);
  assert.equal(fragile.quarterRobustMargin, null);
  const poor = chooseCalibratedMargins(samples(() => -0.12));
  assert.equal(poor.meanMargin, null);
  assert.equal(poor.quarterRobustMargin, null);
});

test("no-wait lots still count, and predicted wins are not treated as observed gains", () => {
  const rows = [
    { date: "2030-01-01", predicted: 0.15, realized: 0.1 },
    { date: "2030-01-02", predicted: 0.25, realized: -0.9 },
    { date: "2030-01-03", predicted: 0, realized: 0 }
  ];
  const result = summarizeMargin(rows, 0.10);
  assert.equal(result.opportunities, 3);
  assert.equal(result.waits, 2);
  assert.equal(result.wins, 1);
  assert.equal(result.losses, 1);
  assert.ok(Math.abs(result.edgeVsEarliestPercent - (-0.8 / 3)) < 1e-12);
  assert.equal(result.meanPredictedOnWaitPercent, 0.2);
  assert.equal(result.meanRealizedOnWaitPercent, -0.4);
  assert.equal(result.nonTieHistoricalWinPercent, 50);
  assert.equal(result.breakEvenNonTieWinPercent, 90);
  assert.equal(summarizeMargin(rows, null).edgeVsEarliestPercent, 0);
});

test("overlap between fit, calibration, or later evaluation does not reach fitting", () => {
  const last = [{ date: "2030-12-31" }];
  const after = [{ date: "2031-01-01" }];
  assert.throws(() => replayMarginCalibration({ training: last, calibration: last, evaluation: { only: after } }), /disjoint/);
  assert.throws(() => replayMarginCalibration({ training: last, calibration: after, evaluation: { only: after } }), /disjoint/);
});
