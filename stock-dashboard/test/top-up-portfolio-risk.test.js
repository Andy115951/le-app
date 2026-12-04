const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpPortfolioRisk, buildTopUpSplitSweep, measurePortfolio,
  acceptableDrawdownPreference } = require("../lib/top-up-portfolio-risk");

const terms = { coreCents: 100, extraCents: 100, initialCents: 100, reserveCents: 0, releaseLags: [0, 0],
  purchaseFeeBps: 0, minOrderCents: 1 };

function sample(prices, dealing = [0, 2], headroom = Infinity) {
  return {
    prices: prices.map((nav, i) => ({ nav, date: `2030-01-0${i + 1}` })),
    days: dealing.map((navIndex) => ({ navIndex, deposit: true, headroom }))
  };
}

function fixture(cap) {
  const market = [];
  for (let time = Date.UTC(2028, 0, 1); time < Date.UTC(2042, 0, 1); time += 86400000) {
    const date = new Date(time);
    if (![0, 6].includes(date.getUTCDay())) market.push({ date: date.toISOString().slice(0, 10), adjustedClose: 100 });
  }
  return { market, nav: market.map(({ date }, i) => ({ date, nav: 2 + Math.cos(i / 11) / 2 + i / 3000 })),
    fromYear: 2030, testYear: 2035, confirmationYear: 2039, through: market.at(-1).date, budgetCents: 16000,
    ...(cap === undefined ? {} : { dealing: { calendarMode: "jointNavProxy", capMode: "constant", limitCents: cap } }) };
}

test("existing holdings and later deposits cannot hide a loss on the normalized portfolio", () => {
  const { days, prices } = sample([100, 100, 50]);
  const result = measurePortfolio(days, prices, terms);
  assert.equal(result.wealth, 350);
  assert.equal(result.maxDrawdownPercent, -50);
  assert.equal(result.trough, "2030-01-03");
});

test("uninvested reserves soften a drawdown on a non-dealing NAV day without altering terminal cash flow", () => {
  const { days, prices } = sample([100, 50, 100]);
  const reference = measurePortfolio(days, prices, terms);
  const delayed = measurePortfolio(days, prices, { ...terms, reserveCents: 50, releaseLags: [1, 0] });
  assert.equal(reference.maxDrawdownPercent, -50);
  assert.ok(Math.abs(delayed.maxDrawdownPercent - (175 / 300 - 1) * 100) < 1e-10);
  assert.equal(delayed.wealth, reference.wealth);
  assert.equal(delayed.troughOffset, 1);
});

test("fees reduce performance at a constant NAV, but shared quota protects regular deposits", () => {
  const { days, prices } = sample([100, 100, 100], [0, 2], 100);
  const result = measurePortfolio(days, prices, { ...terms, purchaseFeeBps: 100 });
  assert.equal(result.corePaid, 200);
  assert.equal(result.extraPaid, 0);
  assert.equal(result.extraPending, 200);
  assert.ok(result.maxDrawdownPercent < 0);
  assert.ok(Math.abs(result.wealth - (300 + 200 / 1.01)) < 1e-8);
});

test("shared quota can make every path identical without implying every dollar was invested", () => {
  const { horizons } = buildTopUpPortfolioRisk(fixture(0));
  for (const h of horizons) {
    assert.ok(h.rolling.windows > 0);
    for (const window of h.windows) {
      for (const policy of Object.values(window.policies)) {
        assert.equal(policy.terminalDeltaBps, 0);
        assert.equal(policy.drawdownImprovementPoints, 0);
        assert.equal(policy.corePendingCents, h.years * 12 * 16000);
        assert.equal(policy.extraPendingCents, h.years * 12 * 4000);
      }
    }
  }
});

test("missing quota disables scoring and a release may not fall beyond the observed settlement", () => {
  const input = fixture();
  input.dealing = { calendarMode: "jointNavProxy", capMode: "periods", limitPeriods: [] };
  const [h] = buildTopUpPortfolioRisk(input).horizons;
  assert.equal(h.rolling.windows, 0);
  assert.ok(h.skipped.length > 0);
  const { days, prices } = sample([100, 100, 100]);
  assert.throws(() => measurePortfolio(days, prices, { ...terms, releaseLags: [0, 1] }), /Unsettled/);
});

test("when quota and fees do not bind, terminal differences scale with the waited fraction", () => {
  const sweep = buildTopUpSplitSweep({ ...fixture(), waitSessions: 22 });
  assert.deepEqual(sweep.reservePercents, [0, 25, 50, 75, 100]);
  for (const { windows, rolling } of sweep.horizons) {
    assert.equal(rolling.matchedFullDeploymentWindows, windows.length);
    assert.equal(Object.keys(rolling.candidates).length, 17);
    const baseline = { status: "feasible", min: 0, max: null };
    assert.deepEqual(rolling.candidates.arrival.breakEvenDrawdownPreference, { mean: baseline, everyWindow: baseline });
    for (const { strategies } of windows) {
      const fullDifference = strategies["100/calendarReserve"].terminalDeltaBps;
      assert.equal(strategies.arrival.terminalDeltaBps, 0);
      assert.ok(Math.abs(fullDifference / 4 - strategies["25/calendarReserve"].terminalDeltaBps) < 1e-8);
      assert.ok(Math.abs(fullDifference / 2 - strategies["50/calendarReserve"].terminalDeltaBps) < 1e-8);
    }
  }
});

test("a risk frontier must not grade windows where all extra principal stayed in the queue", () => {
  const [report] = buildTopUpSplitSweep(fixture(0)).horizons;
  assert.ok(report.rolling.windows > 0);
  assert.equal(report.rolling.excludedPendingWindows, report.rolling.windows);
  assert.equal(report.rolling.matchedFullDeploymentWindows, 0);
  assert.equal(report.rolling.candidates.arrival.meanTerminalDeltaBps, null);
  assert.deepEqual(report.rolling.candidates.arrival.breakEvenDrawdownPreference, { mean: null, everyWindow: null });
  assert.deepEqual(report.rolling.nondominated, []);
});

const outcome = (terminalDeltaBps, drawdownImprovementPoints) => ({ terminalDeltaBps, drawdownImprovementPoints });

test("drawdown break-even intersects lower and upper constraints without averaging away a bad window", () => {
  const cheaperDrawdown = outcome(-12, 0.5);
  assert.deepEqual(acceptableDrawdownPreference([cheaperDrawdown]), { status: "feasible", min: 24, max: null });
  assert.deepEqual(acceptableDrawdownPreference([cheaperDrawdown, outcome(30, -1)]),
    { status: "feasible", min: 24, max: 30 });
  assert.deepEqual(acceptableDrawdownPreference([cheaperDrawdown, outcome(24, -1)]),
    { status: "feasible", min: 24, max: 24 });
  assert.deepEqual(acceptableDrawdownPreference([cheaperDrawdown, outcome(10, -0.75)]), { status: "infeasible" });
  assert.deepEqual(acceptableDrawdownPreference([outcome(-1, -0.125), outcome(10, 0.75)]), { status: "infeasible" });
});

test("losses without smaller drawdown never break even and a zero preference still permits ties", () => {
  assert.deepEqual(acceptableDrawdownPreference([outcome(-1, 0)]), { status: "infeasible" });
  assert.deepEqual(acceptableDrawdownPreference([outcome(0, -1)]), { status: "feasible", min: 0, max: 0 });
  assert.equal(acceptableDrawdownPreference([]), null);
});
