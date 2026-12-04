const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpLocalLumpy, planMonthlyPaydays } = require("../lib/top-up-local-lumpy");
const { buildTopUpLocalDip } = require("../lib/top-up-local-dip");

function fixture(limit) {
  const market = [];
  for (let time = Date.UTC(2028, 0, 1); time < Date.UTC(2042, 0, 1); time += 86400000) {
    const date = new Date(time);
    if (![0, 6].includes(date.getUTCDay())) market.push({ date: date.toISOString().slice(0, 10), adjustedClose: 100 });
  }
  return { market, nav: market.map(({ date }, i) => ({ date, nav: 1 + i / 2000 })),
    fromYear: 2030, testYear: 2035, confirmationYear: 2039, through: market.at(-1).date,
    ...(limit === undefined ? {} : { dealing: { calendarMode: "jointNavProxy", capMode: "constant", limitCents: limit } }) };
}

test("moving extra contributions leaves total funding, regular contributions and the window count unchanged", () => {
  const result = buildTopUpLocalLumpy(fixture());
  for (const h of result.horizons) {
    for (const window of h.windows) {
      const { monthly, irregularQuarterly, annualJanuary } = window.funding;
      assert.equal(window.coreFundedCents, h.years * 12 * 100000);
      assert.equal(window.coreInvestedCents, window.coreFundedCents);
      assert.equal(monthly.fundedCents, irregularQuarterly.fundedCents);
      assert.equal(monthly.fundedCents, annualJanuary.fundedCents);
      assert.equal(annualJanuary.fundedLots, h.years);
      assert.equal(irregularQuarterly.fundedLots, h.years * 4);
      assert.deepEqual(irregularQuarterly.runs.map(({ seed }) => seed), result.rule.irregularSeeds);
    }
    assert.equal(h.schedules.monthly.disjoint.windows, h.schedules.irregularQuarterly.disjoint.windows);
    assert.equal(h.schedules.irregularQuarterly.rolling.windows, h.windows.length);
  }
});

test("the monthly mode matches the original backtest; when no dip arrives, all dates use the fixed deadline", () => {
  const input = fixture();
  const lumpy = buildTopUpLocalLumpy(input);
  const monthly = buildTopUpLocalDip(input);
  for (const [i, horizon] of lumpy.horizons.entries()) {
    const reference = monthly.horizons[i].disjoint.policies.localDip.meanWholeBps;
    assert.equal(horizon.schedules.monthly.disjoint.policies.localDip.meanTerminalDeltaBps, reference);
    for (const o of Object.values(horizon.schedules)) {
      assert.equal(o.disjoint.meanEarlyReleasePercent, 0);
      assert.equal(o.disjoint.meanLocalVersusFixedBps, 0);
      assert.equal(o.disjoint.policies.localDip.meanPendingPercent, 0);
    }
  }
});

test("quota can prevent every extra fill without creating an apparent timing advantage", () => {
  for (const h of buildTopUpLocalLumpy(fixture(0)).horizons) {
    for (const schedule of Object.values(h.schedules)) {
      assert.equal(schedule.disjoint.policies.localDip.meanTerminalDeltaBps, 0);
      assert.equal(schedule.disjoint.policies.localDip.meanPendingPercent, 100);
    }
  }
});

test("unknown shared quota remains unscored and cannot be confused with a zero limit", () => {
  const input = fixture();
  input.dealing = { calendarMode: "jointNavProxy", capMode: "periods", limitPeriods: [] };
  const [five] = buildTopUpLocalLumpy(input).horizons;
  assert.equal(five.schedules.monthly.rolling.windows, 0);
  assert.ok(five.skipped.length);
  assert.ok(five.skipped.every(({ reason }) => reason === "unknown_shared_quota"));
  assert.throws(() => buildTopUpLocalLumpy({ ...input, waitSessions: 63 }), /fixed 22-session/);
});

test("late-month money rolls forward without being backdated or lost at a year boundary", () => {
  const days = Array.from({ length: 400 }, (_, i) => ({
    date: new Date(Date.UTC(2040, 0, i + 1)).toISOString().slice(0, 10)
  })).filter(({ date }) => date !== "2040-02-28" && !(date >= "2040-12-28" && date <= "2041-01-02"));
  const plan = planMonthlyPaydays(days, 2040, 1, 28, 22);
  assert.equal(plan.dates.size, 12);
  assert.equal(plan.crossMonthDeposits, 1);
  assert.ok(plan.dates.has("2040-02-29"));
  assert.ok(plan.dates.has("2041-01-03"));
  assert.equal(planMonthlyPaydays(days.filter(({ date }) => date <= "2041-01-03"), 2040, 1, 28, 22), null);
  const longClosure = days.filter(({ date }) => date < "2040-01-28" || date > "2040-02-29");
  assert.equal(planMonthlyPaydays(longClosure, 2040, 1, 28, 22), null);
});

test("opt-in monthly dates use the same matched windows and cash; day 01 matches the old baseline", () => {
  const input = fixture();
  const off = buildTopUpLocalLumpy(input);
  const on = buildTopUpLocalLumpy({ ...input, testCalendarPaydays: true });
  assert.deepEqual(on.rule.testedCalendarPaydays, [1, 7, 14, 21, 28]);
  assert.equal(off.rule.testedCalendarPaydays, undefined);
  for (const [i, h] of on.horizons.entries()) {
    assert.deepEqual(h.schedules.monthly, off.horizons[i].schedules.monthly);
    assert.deepEqual(h.schedules.day01, h.schedules.monthly);
    for (const [mode, summary] of Object.entries(h.schedules).filter(([key]) => key.startsWith("day"))) {
      assert.equal(summary.disjoint.windows, h.schedules.monthly.disjoint.windows, mode);
      for (const window of h.windows) {
        assert.equal(window.coreInvestedCents, window.coreFundedCents);
        assert.equal(window.funding[mode].fundedCents, window.funding.monthly.fundedCents);
        assert.equal(window.funding[mode].fundedLots, h.years * 12);
      }
    }
  }
  assert.throws(() => buildTopUpLocalLumpy({ ...input, testCalendarPaydays: "true" }), /must be boolean/);
});

test("annual arrival phases retain the same principal, calendar years and mark without treating a blind wait as signal value", () => {
  const input = fixture();
  input.nav = input.nav.map((row) => row.date.slice(5, 7) === "01" && Number(row.date.slice(8)) <= 5
    ? { ...row, nav: row.nav * 1.5 } : row);
  const report = buildTopUpLocalLumpy({ ...input, testAnnualFundingMonths: true });
  assert.deepEqual(report.rule.testedAnnualFundingMonths, Array.from({ length: 12 }, (_, i) => i + 1));
  for (const { windows, schedules, years, annualPhaseSensitivity } of report.horizons) {
    assert.deepEqual(schedules.annual01, schedules.annualJanuary);
    assert.ok(schedules.annual01.disjoint.policies.localDip.meanTerminalDeltaBps > 0);
    assert.equal(annualPhaseSensitivity.disjoint.scoredMonths, 12);
    assert.equal(annualPhaseSensitivity.disjoint.aboveBothMonths, 0);
    assert.deepEqual(annualPhaseSensitivity.disjoint.versusFixedBpsRange, [0, 0]);
    for (const { from, mark, funding, coreFundedCents, coreInvestedCents } of windows) {
      assert.equal(coreFundedCents, coreInvestedCents);
      for (const month of report.rule.testedAnnualFundingMonths) {
        const code = String(month).padStart(2, "0");
        const annual = funding["annual" + code];
        assert.equal(annual.fundedCents, funding.monthly.fundedCents);
        assert.equal(annual.fundedLots, years);
        assert.equal(annual.policies.localDip.pendingPercent, 0);
        const { fundingDates } = annual.runs[0];
        assert.equal(fundingDates.length, years);
        assert.ok(fundingDates.every((date, j) => date.slice(0, 7) === (Number(from.slice(0, 4)) + j) + "-" + code));
        assert.ok(fundingDates.at(-1) < mark);
      }
    }
  }
});

test("the annual phase comparison rejects quotas and does not score an empty panel", () => {
  assert.throws(() => buildTopUpLocalLumpy({ ...fixture(0), testAnnualFundingMonths: true }), /unrestricted funding/);
  assert.throws(() => buildTopUpLocalLumpy({ ...fixture(), testAnnualFundingMonths: 12 }), /must be boolean/);
  const [five, ten] = buildTopUpLocalLumpy({ ...fixture(), through: "2033-12-31", fromYear: 2030,
    testYear: 2031, confirmationYear: 2032, testAnnualFundingMonths: true }).horizons;
  for (const series of [five, ten]) {
    assert.deepEqual(series.annualPhaseSensitivity.disjoint, { scoredMonths: 0, aboveEarliestMonths: 0,
      aboveBothMonths: 0, versusEarliestBpsRange: null, versusFixedBpsRange: null });
  }
});
