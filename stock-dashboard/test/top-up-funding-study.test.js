const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpFundingStudy, plannedDates, planFunding, planAnnualFundingMonth } = require("../lib/top-up-funding-study");

function fixture() {
  const market = [];
  for (let t = Date.UTC(2028, 0, 1); t < Date.UTC(2042, 0, 1); t += 86_400_000) {
    const bar = new Date(t);
    if ([0, 6].includes(bar.getUTCDay())) continue;
    market.push({ date: bar.toISOString().slice(0, 10), adjustedClose: 100 });
  }
  const nav = market.map(({ date }, i) => ({ date, nav: 1 + i / 2000 }));
  return { market, nav, fromYear: 2030, testYear: 2035, confirmationYear: 2039, through: market.at(-1).date };
}

test("funding dates are deterministic calendar choices; an irregular date never comes from the price path", () => {
  for (const seed of [1, 2, 12]) {
    const plan = plannedDates(2030, 2, "irregularQuarterly", seed);
    assert.equal(plan.length, 8);
    assert.ok(plan.every(({ date, before }) => date < before));
    assert.deepEqual(plan.slice(4), plannedDates(2031, 1, "irregularQuarterly", seed));
  }
  assert.notDeepEqual(plannedDates(2030, 2, "irregularQuarterly", 1), plannedDates(2030, 2, "irregularQuarterly", 12));
  assert.equal(plannedDates(2030, 1, "annualJanuary", 0)[0].date, "2030-01-01");
  assert.equal(plannedDates(2030, 1, "annualOctober", 0)[0].date, "2030-10-01");
});

test("a closed scheduled day moves only forward within its funding period", () => {
  const days = [{ date: "2029-12-31" }, { date: "2030-01-03" }, { date: "2030-02-01" }];
  assert.deepEqual(planFunding(days, 2030, 1, "annualJanuary", 0), new Set(["2030-01-03"]));
  assert.equal(planFunding(days.filter(({ date }) => date !== "2030-01-03"), 2030, 1, "annualJanuary", 0), null);
});

test("the annual month comparison never funds from an earlier month or from the next year", () => {
  const days = [{ date: "2030-11-29" }, { date: "2030-12-02" }, { date: "2031-01-03" }, { date: "2031-12-01" }];
  assert.deepEqual(planAnnualFundingMonth(days, 2030, 2, 12), new Set(["2030-12-02", "2031-12-01"]));
  assert.equal(planAnnualFundingMonth(days.slice(2), 2030, 2, 12), null);
  assert.throws(() => planAnnualFundingMonth(days, 2030, 2, 13), /1 through 12/);
});

test("both horizons use equal cash and common valuation; seed variants are not counted as windows", () => {
  const options = fixture();
  const { horizons: [five, ten] } = buildTopUpFundingStudy(options);
  for (const horizon of [five, ten]) {
    assert.ok(horizon.windows.length > 0);
    const w = horizon.windows[0];
    assert.ok(w.mark > w.until);
    assert.equal(w.funding.monthly.scheduledDeposits, horizon.years * 12);
    assert.equal(w.funding.quarterly.scheduledDeposits, horizon.years * 4);
    assert.equal(w.funding.annualOctober.scheduledDeposits, horizon.years);
    assert.equal(w.funding.annualOctober.runs[0].annualLag.shifts, horizon.years - 1);
    assert.equal(horizon.results.annualJanuary.rolling.annualLagDiagnostic.maxAbsoluteCashDaysGap, 0);
    assert.equal(w.funding.irregularQuarterly.runs.length, 12);
    assert.equal(horizon.results.irregularQuarterly.rolling.windows, horizon.windows.length);
    for (const result of Object.values(horizon.results)) {
      assert.ok(result.disjoint.policies.calendarReserve.meanTerminalDeltaPercent < 0);
      assert.equal(result.disjoint.policies.arrival.meanTerminalDeltaPercent, 0);
    }
  }
});

test("unknown quota is never interpreted as a filled trade", () => {
  const options = fixture();
  options.dealing = { calendarMode: "jointNavProxy", capMode: "periods", limitPeriods: [] };
  const { horizons } = buildTopUpFundingStudy(options);
  assert.equal(horizons[0].results.monthly.rolling.windows, 0);
  assert.equal(horizons[0].windows[0].funding.annualJanuary.status, "unknown_quota");
  assert.equal(horizons[1].results.irregularQuarterly.disjoint.policies.arrival.meanTerminalDeltaPercent, null);
});
