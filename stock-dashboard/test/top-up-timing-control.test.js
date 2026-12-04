const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpTimingControl } = require("../lib/top-up-timing-control");
const { simulateExtraAllocation } = require("../lib/extra-allocation-study");

function fixture() {
  const market = Array.from({ length: 4500 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), adjustedClose: 100
  }));
  const nav = market.map(({ date }, i) => ({ date, nav: 1 + i / 2700 + 0.12 * Math.sin(i / 60) }));
  for (const day of market) {
    if (day.date >= "2029-04-03" && day.date < "2029-07-01") day.adjustedClose = 79;
    if (day.date >= "2033-03-10" && day.date < "2033-06-01") day.adjustedClose = 84;
  }
  return { market, nav, fromYear: 2028, testYear: 2032, confirmationYear: 2035, through: market.at(-1).date };
}

test("a blind schedule cannot be delayed by an earlier contribution with a later due date", () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ date: `2031-01-0${i + 1}`, nav: 1 }));
  const days = rows.map(({ date }, i) => ({ date, i, navIndex: i, deposit: [0, 1, 3].includes(i),
    headroom: Infinity, hits: new Set() }));
  const report = simulateExtraAllocation("calendarReserve", days, { rows, endIndex: 7 }, {
    budgetCents: 1000, reservePercent: 50, waitSessions: 6, minOrderCents: 1, purchaseFeeBps: 0,
    cashAnnualYieldPercent: 0, delayPlan: [6, 0, 1], trackSchedule: true
  });
  assert.deepEqual(report.releaseLags, [6, 0, 1]);
  assert.equal(report.cashDealingDaysPerFundedUnit, 7 / 6);
  assert.equal(report.endingCashCents, 0);
  assert.equal(report.endingValueCents, 3000);
});

test("rotations preserve the funded cash exposure exactly without a quota and use a common maturity date", () => {
  const report = buildTopUpTimingControl(fixture());
  const hit = report.cohorts.find((row) => row.from === "2032-01-01");
  assert.ok(hit.markDate > hit.until);
  assert.equal(hit.policies.review15And20.signal.contributions, 36 * 100_000);
  assert.equal(hit.policies.review15And20.signal.endingReserveCents, 0);
  assert.ok(new Set(hit.policies.review15And20.signal.releaseLags).size > 1);
  for (const row of report.cohorts) for (const p of Object.values(row.policies)) {
    assert.equal(p.matchedHistorical.controls, 35);
    assert.equal(p.seasonalHistorical.controls, 2);
    assert.equal(p.matchedHistorical.maxAbsoluteCashDaysDelta, 0);
    assert.equal(p.seasonalHistorical.maxAbsoluteCashDaysDelta, 0);
  }
});

test("prior plans are precommitted and do not change when target market signals are altered", () => {
  const options = fixture();
  const a = buildTopUpTimingControl(options);
  const target = "2032-01-01";
  const before = a.cohorts.find((row) => row.from === target);
  assert.ok(before.lastDonorMarkDate < before.from);
  assert.ok(before.donorCount > 0);
  assert.equal(a.cohorts[0].policies.review15And20.frozenPrior, null);
  for (const row of options.market) if (row.date >= target) row.adjustedClose = 100;
  const b = buildTopUpTimingControl(options);
  const after = b.cohorts.find((row) => row.from === target);
  assert.deepEqual(a.cohorts.filter((row) => row.markDate < target), b.cohorts.filter((row) => row.markDate < target));
  assert.notDeepEqual(before.policies.review15And20.signal.releaseLags, after.policies.review15And20.signal.releaseLags);
  assert.equal(before.policies.review15And20.frozenPrior.meanEndingValueCents,
    after.policies.review15And20.frozenPrior.meanEndingValueCents);
  assert.equal(before.policies.review15And20.frozenPrior.meanCashDays, after.policies.review15And20.frozenPrior.meanCashDays);
});

test("unknown quota excludes cohorts instead of assigning artificial matched purchase dates", () => {
  const report = buildTopUpTimingControl({ ...fixture(), dealing: { calendarMode: "jointNavProxy", capMode: "periods" } });
  assert.equal(report.holdout.rolling.cohorts, 0);
  assert.ok(report.skipped.some((row) => row.reason === "missing_quota_or_lags"));
});
