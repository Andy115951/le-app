const assert = require("node:assert/strict");
const { test } = require("node:test");
const { fitFixedDuration, scoreChronologicalDuration, settledTraining } = require("../lib/top-up-five-day-chronological-control");

test("calibration excludes five-year-old months and labels not available strictly before the year", () => {
  const dates = ["2025-12-29", "2025-12-30", "2025-12-31", "2026-01-01", "2026-01-02"];
  const months = [{ start: "2020-12-01", markIndex: 0 }, { start: "2025-10-01", markIndex: 0 },
    { start: "2025-11-01", markIndex: 1 }, { start: "2026-01-01", markIndex: 2 }];
  assert.deepEqual(settledTraining(months, dates.map((date) => ({ date })), 2026), [months[1]]);
});

function fixture() {
  const rows = Array.from({ length: 84 }, (_, index) =>
    ({ index, date: `2026-${String(Math.floor(index / 7) + 1).padStart(2, "0")}-${String(index % 7 + 1).padStart(2, "0")}`,
      nav: 1 + (index % 5) / 10, headroom: 2000 }));
  return { rows, deposits: rows.filter(({ index }) => index % 7 === 0), endIndex: rows.length - 1, budgetCents: 1000,
    protocol: { purchaseFeeBps: 0, reservePercent: 50 }, signalLags: Array.from({ length: 12 }, (_, i) => i % 2 ? 4 : 2) };
}

test("fit only cash deployment, never choose the fixed duration by NAV or return", () => {
  const input = fixture(), baseline = fitFixedDuration(input);
  assert.deepEqual(baseline, { status: "calibrated_before_year", lag: 3, activeMonths: 12, trainingFillDistanceDays: 0 });
  assert.deepEqual(fitFixedDuration({ ...input, rows: input.rows.map((row, i) => ({ ...row, nav: 2 + i * i })) }), baseline);
  assert.equal(fitFixedDuration({ ...input, signalLags: [0, ...input.signalLags.slice(1)] }).status, "too_few_training_waits");
});

test("an active held-out lot needs its original year's fixed control, and equal deployed principal", () => {
  const input = fixture();
  assert.equal(scoreChronologicalDuration(input, new Map()).status, "not_calibrated_for_all_active_months");
  const fit = new Map([[2026, { lag: 3 }]]);
  const outcome = scoreChronologicalDuration(input, fit);
  assert.equal(outcome.status, "priced");
  assert.equal(outcome.modelExtraCashDelayDays, outcome.fixedExtraCashDelayDays);
  const tight = input.rows.map((row) => ({ ...row, headroom: 99 }));
  assert.equal(scoreChronologicalDuration({ ...input, rows: tight }, fit).status, "unmatched_principal");
});
