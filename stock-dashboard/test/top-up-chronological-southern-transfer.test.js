const test = require("node:test");
const assert = require("node:assert/strict");
const { chooseLockedShallow, auditProjectedMonthEndCutoffs,
  selectMonthEndFraction, auditSettledYearReliability } = require("../lib/top-up-chronological-southern-transfer");
const { settledAnnualTraining } = require("../lib/top-up-joint-rule-screen");

test("apply the locked policy by nominal month even if the receipt moves into January", () => {
  const choose = chooseLockedShallow([0.5, 1.5], { 2025: "shallow1", 2026: "earliest" });
  const nextYearReceipt = { date: "2026-01-02", index: 0 };
  assert.equal(choose(nextYearReceipt, { nominal: "2025-12-28", offset: 1 }), 1);
  assert.equal(choose(nextYearReceipt, { nominal: "2026-01-01", offset: 0 }), 0);
  assert.throws(() => choose(nextYearReceipt, { nominal: "2024-12-28", offset: 1 }), /No supported locked rule/);
});

test("next-year selection uses only consecutive completed training years before January", () => {
  const annual = Array.from({ length: 6 }, (_, i) => ({ year: 2020 + i, mark: (2021 + i) + "-02-10" }));
  assert.deepEqual(settledAnnualTraining(annual, 2026, "2026-01-01"), annual.slice(0, -1));
  assert.deepEqual(settledAnnualTraining(annual.slice(1), 2026, "2026-01-01"), []);
});

test("enumerate mixed cutoff paths and test cancellations without removing funding", () => {
  const rows = Array.from({ length: 104 }, (_, index) => {
    const date = new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10);
    return { date, index, nav: 100 + index, grossCents: 1000000, minOrderCents: 100, deposit: date.endsWith("-01") };
  });
  const policy = ({ date }, { nominal, offset }) => {
    assert.ok(date >= nominal);
    return offset ? 1 : 0;
  };
  const protocol = { waitSessions: 22, reservePercent: 50, ordinaryCents: 0, purchaseFeeBps: 0 };
  const report = auditProjectedMonthEndCutoffs({ rows, protocol, from: "2026-01-01", choose: policy, reservePercents: [0, 10] });
  assert.deepEqual(report.months, ["2026-01", "2026-02"]);
  assert.equal(report.patterns, 4);
  for (const amount of Object.values(report.byLot)) {
    assert.equal(amount.matched, 4);
    assert.equal(amount.matchedAfterCancelOne, 3);
    assert.equal(amount.negative, 3);
    assert.equal(amount.negativeAfterCancelOne, 1);
    assert.deepEqual(amount.worst.missed, report.months);
  }
  assert.equal(report.byFraction[0][4000].matchedAfterCancelOne, 0);
  assert.equal(report.byFraction[0][4000].worst.edgePercent, 0);
  assert.equal(report.byFraction[10][4000].negativeAfterCancelOne, 1);
  assert.equal(report.byFraction[10][4000].comparedAfterCancelOne, 3);
  assert.equal(report.byFraction[10][4000].differentNegativeAfterCancelOne, 0);
  const fit = selectMonthEndFraction({ rows, protocol, choose: () => 1, decisionDate: "2026-04-01" });
  assert.equal(fit.fraction, 0);
  assert.ok(fit.mark < fit.decisionDate);
  assert.deepEqual(fit.months, ["2026-01", "2026-02"]);
  assert.ok(fit.worstCaseByFractionPercent[10] < 0);
});

test("year-by-year replay stops before the next year and preserves the later matched report", () => {
  const rows = Array.from({ length: 196 }, (_, index) => {
    const date = new Date(Date.UTC(2025, 9, index + 1)).toISOString().slice(0, 10);
    return { date, index, nav: 100 + (index % 13), grossCents: 1000000, minOrderCents: 100, deposit: date.endsWith("-01") };
  });
  const protocol = { waitSessions: 22, reservePercent: 50, ordinaryCents: 0, purchaseFeeBps: 0 };
  const projection = { year: 2026, decisionDate: "2026-01-01" };
  const depths = rows.map(() => 2), choices = { 2025: "shallow1", 2026: "shallow1" };
  const mixed = auditProjectedMonthEndCutoffs({ rows, protocol, from: projection.decisionDate,
    choose: chooseLockedShallow(depths, choices), includeReliability: true });
  const years = auditSettledYearReliability({ rows, protocol, choices, depths, projection, mixed });
  assert.deepEqual(years[2025].months, ["2025-10", "2025-11"]);
  assert.ok(years[2025].mark < projection.decisionDate);
  assert.deepEqual(years[2026].months, mixed.months);
  assert.deepEqual(years[2026].reliability, mixed.reliability);
  assert.equal(years[2025].reliability[4000].minimumExpectedEdgeIfAlwaysWorstCancelAcrossMissCounts, 0);
});
