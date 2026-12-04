const test = require("node:test");
const assert = require("node:assert/strict");
const { chooseAnnualMonthRule, compareAnnualMonthRule, annualMonthSelectionReport } = require("../lib/top-up-annual-month-selection");
const { startAnnualVisitAudit } = require("../lib/top-up-once-yearly-wait");

test("An annual trigger must beat both earliest and first eligible across a majority of completed years", () => {
  const history = Array.from({ length: 4 }, (_, i) => ({
    year: String(2020 + i), mark: (2020 + i) + "-12-01",
    edges: [
      { blind: 0.2, nearHigh: 0.5, drop2: 0.1, weakWeek: i < 2 ? 3 : 0 },
      { blind: -0.3, nearHigh: i < 3 ? 0.4 : -0.1, drop2: -0.1, weakWeek: i < 2 ? 3 : 0 }
    ]
  }));
  assert.equal(chooseAnnualMonthRule(history.slice(0, 3), "2024-01-01").selected, "earliest");
  const selected = chooseAnnualMonthRule(history, "2024-01-01");
  assert.equal(selected.selected, "nearHigh");
  assert.equal(selected.candidates.nearHigh.wins, 3);
  assert.equal(selected.candidates.weakWeek.wins, 2);
  assert.ok(selected.candidates.weakWeek.average > selected.candidates.nearHigh.average);
  assert.equal(selected.candidates.nearHighOrDrop2.average, null);
  assert.throws(() => chooseAnnualMonthRule(history, "2023-12-01"), /earlier settled years/);
  assert.throws(() => chooseAnnualMonthRule([history[0], history[0]], "2024-01-01"), /distinct earlier settled years/);
  assert.deepEqual(compareAnnualMonthRule({ blind: 0.2, skipOne: -0.1, skipTwo: 0.3, drop2: null }, "earliest"),
    { vsEarliest: 0, vsFirstEligible: -0.2, vsSecondEligible: 0.1, vsThirdEligible: -0.3 });
  assert.equal(compareAnnualMonthRule({ blind: 0.2, drop2: null }, "drop2").vsFirstEligible, null);
});

test("Blind ordinal controls skip eligible offers, not calendar months or later prices", () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({
    i, date: "2030-01-" + String(i + 1).padStart(2, "0"), headroom: i ? 10000 : 5000,
    grossCents: i ? 10000 : 5000, nav: 150 - i, deposit: [0, 7, 14, 21].includes(i)
  }));
  const months = ["2030-01", "2030-02", "2030-03", "2030-04"];
  const audit = startAnnualVisitAudit(months, 10000, { reservePercent: 50, purchaseFeeBps: 0 },
    { onlyMonthRules: true, pick: () => ({ blind: true }) });
  for (let mask = 0; mask < 16; mask++) audit.add(mask, rows);
  const { blind, skipOne, skipTwo } = audit.report().rules;
  assert.deepEqual(blind.selectedReceiptMonths, { "2030-02": 16 });
  assert.deepEqual(skipOne.selectedReceiptMonths, { "2030-03": 16 });
  assert.deepEqual(skipTwo.selectedReceiptMonths, { "2030-04": 16 });
});

test("The chronological report can update only after the tested proxy year has settled", () => {
  const make = (year, nearHigh, skipOne) => {
    const rules = Object.fromEntries(Object.entries({ nearHigh, skipOne, blind: 0 })
      .map(([key, weightedWithinBudgetPercent]) => [key, { weightedWithinBudgetPercent }]));
    const audits = { 80000: { rules } };
    return { mark: year + "-12-01", funds: { cathay: audits, guangfa: audits }, annualVisitTest: audits };
  };
  const training = Object.fromEntries([2020, 2021, 2022, 2023].map((year, i) =>
    [year, make(year, i === 3 ? -0.05 : 0.1, i < 2 ? 0.1 : -0.05)]));
  const holdout = { from: "2024-01-01", byGrossCapCents: { 100000: { 2024: make(2024, -2, 0.5) } } };
  const report = annualMonthSelectionReport(training, holdout, { 2025: make(2025, 1, -3), 2026: make(2026, 1, 1) });
  assert.equal(report.frozen.selected, "nearHigh");
  assert.equal(report.ordinalFrozen.selected, "earliest");
  assert.equal(report.byExpandingYear[2024].expanding.selected, "nearHigh");
  assert.equal(report.byExpandingYear[2024].proxyByCap[100000].cathay[80000].expanding.vsEarliest, -2);
  assert.equal(report.byExpandingYear[2025].expanding.selected, "earliest");
  assert.equal(report.byExpandingYear[2025].ordinalExpanding.selected, "skipOne");
  assert.equal(report.byExpandingYear[2025].southern[80000].ordinalExpanding.vsEarliest, -3);
  assert.deepEqual(report.byExpandingYear[2026].ordinalExpanding.years, [2020, 2021, 2022, 2023, "2024"].map(String));
});
