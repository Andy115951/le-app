const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpTimingBound, extremes, opportunityProfile } = require("../lib/top-up-timing-bound");

function fixture(factor = (i) => 1 + i / 1000) {
  const market = [];
  for (let t = Date.UTC(2028, 0, 1); t < Date.UTC(2042, 0, 1); t += 86_400_000) {
    const d = new Date(t);
    if (![0, 6].includes(d.getUTCDay())) market.push({ date: d.toISOString().slice(0, 10), adjustedClose: 100 });
  }
  const nav = market.map(({ date }, i) => ({ date, nav: factor(i) }));
  return { market, nav, fromYear: 2030, testYear: 2035, confirmationYear: 2039, through: market.at(-1).date };
}

test("only reserve cash waits, ties favor arrival, and every date is within the funded window", () => {
  const prices = [100, 80, 120, 110];
  const result = extremes(prices, [0], 2, 3, 100, 50);
  assert.equal(result.earliest, 110);
  assert.equal(result.best, 123.75);
  assert.ok(Math.abs(result.worst - 100.83333333333) < 1e-9);
  assert.equal(result.meanBestWait, 1);
  assert.equal(result.meanWorstWait, 2);
  assert.equal(extremes([100, 100, 110], [0], 1, 2, 100, 50).earliestAlreadyBestPercent, 100);
  assert.throws(() => extremes(prices, [2], 2, 3, 100, 50), /cover every candidate/);
});

test("rising NAV leaves no upside to waiting and the fixed deadline matches the lower bound", () => {
  const report = buildTopUpTimingBound(fixture());
  assert.equal(report.nonDeployable, true);
  for (const horizon of report.horizons) {
    assert.ok(horizon.disjoint.windows > 0);
    for (const row of horizon.windows) {
      assert.equal(row.fundedMonths, horizon.years * 12);
      assert.equal(row.bounds[63].upper.wholePortfolioDeltaBps, 0);
      assert.equal(row.bounds[63].raw.earliestAlreadyBestPercent, 100);
      assert.equal(row.bounds[63].raw.opportunity.topFivePercentGainShare, null);
      assert.equal(row.bounds[63].gatedPortfolioBps[10], 0);
      assert.ok(row.bounds[63].lower.wholePortfolioDeltaBps < 0);
      assert.ok(Math.abs(row.bounds[63].lower.wholePortfolioDeltaBps -
        row.realized.calendarReserve.wholePortfolioDeltaBps) < 1e-8);
    }
  }
});

test("a wider window cannot tighten the extrema; a held position only dilutes portfolio impact", () => {
  const input = fixture((i) => 1.01 + Math.cos(i / 11) * 0.2 + i / 2000);
  const held = buildTopUpTimingBound(input);
  const empty = buildTopUpTimingBound({ ...input, initialMonths: 0 });
  for (const [i, { windows }] of held.horizons.entries()) {
    for (const [j, row] of windows.entries()) {
      const [one, short, middle, long] = [1, 5, 22, 63].map((wait) => row.bounds[wait]);
      assert.ok(one.raw.best <= short.raw.best && one.raw.worst >= short.raw.worst);
      assert.ok(Math.abs(row.oneDay.upperExtraPercent - one.upper.extraOnlyDeltaPercent) < 1e-9);
      assert.ok(Math.abs(row.oneDay.lowerExtraPercent - one.lower.extraOnlyDeltaPercent) < 1e-9);
      assert.ok(middle.upper.wholePortfolioDeltaBps >= middle.gatedPortfolioBps[10] - 1e-8);
      assert.ok(middle.gatedPortfolioBps[10] >= middle.gatedPortfolioBps[15]);
      assert.ok(middle.gatedPortfolioBps[15] >= middle.gatedPortfolioBps[20]);
      assert.ok(short.raw.best <= middle.raw.best && middle.raw.best <= long.raw.best);
      assert.ok(short.raw.worst >= middle.raw.worst && middle.raw.worst >= long.raw.worst);
      const without = empty.horizons[i].windows[j].bounds[63];
      assert.equal(long.upper.extraOnlyDeltaPercent, without.upper.extraOnlyDeltaPercent);
      assert.ok(long.upper.wholePortfolioDeltaBps < without.upper.wholePortfolioDeltaBps);
    }
  }
});

test("drawdown ceilings and concentration use the same positive units without removing any funding", () => {
  const gains = [
    { date: "2031-01-02", depth: 9.9, units: 6 },
    { date: "2031-02-02", depth: 15, units: 1 },
    { date: "2032-02-02", depth: 20, units: 3 },
    { date: "2032-07-02", depth: 12, units: 0 }
  ];
  const { largestYearGainShare, topFivePercentGainShare, drawdownGates } = opportunityProfile(gains);
  assert.equal(largestYearGainShare, 70);
  assert.equal(topFivePercentGainShare, 60);
  assert.deepEqual(drawdownGates[10], { eligibleLots: 3, gainUnits: 4, gainSharePercent: 40 });
  assert.deepEqual(drawdownGates[15], { eligibleLots: 2, gainUnits: 4, gainSharePercent: 40 });
  assert.deepEqual(drawdownGates[20], { eligibleLots: 1, gainUnits: 3, gainSharePercent: 30 });
  assert.throws(() => opportunityProfile([{ ...gains[0], depth: null }]), /252 earlier/);
});

test("a subsequent low may change the hindsight price but cannot relabel the funded lot's drawdown", () => {
  const input = fixture((i) => 1 + i / 1000);
  const from = "2030-01-01";
  const dipDate = input.market.find(({ date }) => date > from).date;
  const prices = input.nav.map((row) => row.date === dipDate ? { ...row, nav: 0.5 } : row);
  const market = input.market.map((row) => row.date === dipDate ? { ...row, adjustedClose: 75 } : row);
  const r = buildTopUpTimingBound({ ...input, market, nav: prices }).horizons[0].windows[0].bounds[1];
  assert.ok(r.upper.wholePortfolioDeltaBps > 0);
  assert.equal(r.raw.opportunity.drawdownGates[20].eligibleLots, 0);
  assert.equal(r.gatedPortfolioBps[20], 0);
});

test("model fails closed for finite allowances, purchase costs, cash yield, or sub-minimum tranches", () => {
  const input = fixture();
  assert.throws(() => buildTopUpTimingBound({ ...input,
    dealing: { calendarMode: "jointNavProxy", capMode: "constant", limitCents: 1000 } }), /no quotas/);
  assert.throws(() => buildTopUpTimingBound({ ...input, purchaseFeeBps: 12 }), /no quotas/);
  assert.throws(() => buildTopUpTimingBound({ ...input, cashAnnualYieldPercent: 2 }), /no quotas/);
  assert.throws(() => buildTopUpTimingBound({ ...input, extraPercent: 1, minOrderCents: 1000 }), /order minimum/);
});
