const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpPortfolioImpact, combine, allocateCoreHeadroom, historicalRobustness } = require("../lib/top-up-portfolio-impact");

function fixture() {
  const market = [];
  for (let t = Date.UTC(2028, 0, 1); t < Date.UTC(2042, 0, 1); t += 86_400_000) {
    const d = new Date(t);
    if (![0, 6].includes(d.getUTCDay())) market.push({ date: d.toISOString().slice(0, 10), adjustedClose: 100 });
  }
  const nav = market.map(({ date }, i) => ({ date, nav: 1 + i / 1000 }));
  return { market, nav, fromYear: 2030, testYear: 2035, confirmationYear: 2039, through: market.at(-1).date };
}

test("whole-portfolio performance scales the extra-sleeve difference by its terminal weight", () => {
  const result = combine(8000, 0, 2000, 2010);
  assert.ok(Math.abs(result.extraOnlyDeltaPercent - 0.5) < 1e-10);
  assert.equal(result.wholePortfolioDeltaBps, 10);
  assert.equal(result.referenceExtraWeightPercent, 20);
  assert.equal(result.screenSleeveEdgeAsPortfolioBps, 10);
  const withHoldings = combine(8000, 10_000, 2000, 2010);
  assert.equal(withHoldings.wholePortfolioDeltaBps, 5);
  assert.equal(withHoldings.screenSleeveEdgeAsPortfolioBps, 5);
});

test("adding an untouched starting position changes the portfolio denominator, not the extra strategy", () => {
  const report = buildTopUpPortfolioImpact(fixture());
  for (const horizon of report.horizons) {
    const unheld = horizon.profiles["monthly-25-0"].disjoint;
    const held = horizon.profiles["monthly-25-24"].disjoint;
    assert.ok(unheld.windows > 0);
    assert.equal(unheld.windows, held.windows);
    assert.equal(unheld.policies.arrival.meanReferenceExtraWeightPercent, 20);
    assert.ok(held.policies.arrival.meanReferenceExtraWeightPercent < 20);
    assert.equal(unheld.policies.calendarReserve.meanExtraOnlyDeltaPercent, held.policies.calendarReserve.meanExtraOnlyDeltaPercent);
    assert.ok(unheld.policies.calendarReserve.meanWholePortfolioDeltaBps < held.policies.calendarReserve.meanWholePortfolioDeltaBps);
    assert.equal(held.policies.arrival.meanWholePortfolioDeltaBps, 0);
  }
});

test("extra funding schedules each compare against their own earliest release, not other deposit dates", () => {
  const [five] = buildTopUpPortfolioImpact(fixture()).horizons;
  for (const key of ["monthly-25-24", "annualJanuary-25-24", "irregularQuarterly-25-24"]) {
    assert.equal(five.profiles[key].rolling.windows, five.windows.length);
    assert.equal(five.profiles[key].rolling.policies.arrival.meanWholePortfolioDeltaBps, 0);
    assert.ok(five.profiles[key].rolling.policies.calendarReserve.meanWholePortfolioDeltaBps < 0);
  }
});

test("independent sleeve arithmetic cannot imply that both may spend the same finite quota", () => {
  const input = fixture();
  input.dealing = { calendarMode: "jointNavProxy", capMode: "constant", limitCents: 1000 };
  assert.throws(() => buildTopUpPortfolioImpact(input), /sharedQuota is explicitly enabled/);
});

test("priority reserves only the regular order actually filled each day, including carried backlog", () => {
  const days = [{ deposit: true, headroom: 10 }, { deposit: false, headroom: 10 }, { deposit: false, headroom: 10 },
    { deposit: true, headroom: 5 }, { deposit: false, headroom: 10 }, { deposit: false, headroom: 10 }];
  const { remainingDays, consumed, uninvested } = allocateCoreHeadroom(days, 14, 6);
  assert.deepEqual(remainingDays.map((day) => day.headroom), [0, 10, 10, 5, 0, 2]);
  assert.equal(consumed, 28);
  assert.equal(uninvested, 0);
  assert.equal(allocateCoreHeadroom([{ deposit: true, headroom: null }], 14, 6), null);
});

test("a cap can consume all capacity with regular contributions without inventing extra trades", () => {
  const input = fixture();
  input.sharedQuota = true;
  input.dealing = { calendarMode: "jointNavProxy", capMode: "constant", limitCents: 1000 };
  for (const h of buildTopUpPortfolioImpact(input).horizons) {
    for (const row of h.windows) assert.ok(row.core.investedCents < row.core.contributedCents);
    const blend = h.profiles["monthly-25-24"].disjoint;
    for (const policy of Object.values(blend.policies)) {
      assert.equal(policy.meanWholePortfolioDeltaBps, 0);
      assert.equal(policy.meanExtraUninvestedPrincipalPercent, 100);
      assert.equal(policy.meanExtraUninvestedAtFundingEndPercent, 100);
      assert.ok(policy.meanCoreUninvestedPrincipalPercent > 0);
      assert.ok(policy.meanCoreUninvestedAtFundingEndPercent > policy.meanCoreUninvestedPrincipalPercent);
    }
  }
});

test("a gap in a quota history is not treated as unlimited or as a closure", () => {
  const input = fixture();
  input.sharedQuota = true;
  input.dealing = { calendarMode: "jointNavProxy", capMode: "periods",
    limitPeriods: [{ from: "2030-01-01", through: "2030-12-31", limitCents: 4000 }] };
  const report = buildTopUpPortfolioImpact(input);
  assert.ok(report.horizons[0].skipped.length);
  assert.equal(report.horizons[0].skipped[0].reason, "unknown_shared_quota");
  assert.equal(report.horizons[0].profiles["monthly-25-24"].disjoint.windows, 0);
  assert.deepEqual(report.horizons[0].profiles["monthly-25-24"].robustness.rolling.minWorstRegretRules, []);
});

test("rotating the origin respects each settlement tail and regrets use the best rule on that same window", () => {
  const row = (year, review) => ({ from: `${year}-01-01`, mark: `${year + 5}-03-01`, profiles: { example:
    Object.fromEntries(["arrival", "calendarReserve", "review15And20", "review10To20", "monthly10"].map((key) =>
      [key, { wholePortfolioDeltaBps: key === "arrival" ? 0 : key === "review15And20" ? review : -10 }]))
  } });
  const result = historicalRobustness([row(2030, 3), row(2035, -2), row(2036, 1)], "example", 2030, 5);
  assert.deepEqual(result.origins[0].starts, ["2030-01-01", "2036-01-01"]);
  assert.deepEqual(result.origins[1].starts, ["2035-01-01"]);
  assert.equal(result.distinctOriginSchedules, 2);
  assert.deepEqual(result.originSensitivity.review15And20, { meanEdgeRangeBps: [-2, 2],
    originsWithPositiveMean: 1, originsWithNegativeMean: 1 });
  assert.equal(result.rolling.policies.arrival.worstRegretBps, 3);
  assert.equal(result.rolling.policies.review15And20.worstRegretBps, 2);
  assert.deepEqual(result.rolling.minWorstRegretRules, ["review15And20"]);
});

test("optional annual panels preserve January and compare each month against its own earliest fill", () => {
  const input = fixture();
  const report = buildTopUpPortfolioImpact({ ...input, annualMonthSweep: true });
  for (const { windows, profiles, annualMonthPanel, annualMonthExcludedWindows } of report.horizons) {
    assert.equal(Object.keys(annualMonthPanel).length, 12);
    assert.equal(annualMonthExcludedWindows, 0);
    assert.deepEqual(annualMonthPanel[1].disjoint, profiles["annualJanuary-25-24"].disjoint);
    assert.notEqual(windows[0].profiles["annual-1-25-24"].arrival.referenceWholeTerminalCents,
      windows[0].profiles["annual-12-25-24"].arrival.referenceWholeTerminalCents);
    for (const month of Object.values(annualMonthPanel)) {
      assert.equal(month.rolling.windows, windows.length);
      assert.equal(month.rolling.policies.arrival.meanWholePortfolioDeltaBps, 0);
      assert.ok(month.rolling.policies.calendarReserve.meanWholePortfolioDeltaBps < 0);
    }
  }
});
