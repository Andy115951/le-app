const test = require("node:test");
const assert = require("node:assert/strict");
const { buildDcaDrawdownStudy, getExtraBuyAllowance, parseQqqAdjustedCloseCsv } = require("../lib/dca-drawdown-study");

function history(rows) {
  const warmup = [];
  for (let t = Date.parse(rows[0][0] + "T00:00:00Z") - 86_400_000; warmup.length < 252; t -= 86_400_000) {
    const day = new Date(t);
    if (day.getUTCDay() === 0 || day.getUTCDay() === 6) continue;
    warmup.unshift({ date: day.toISOString().slice(0, 10), adjustedClose: 100 });
  }
  return [...warmup, ...rows.map(([date, adjustedClose]) => ({ date, adjustedClose }))];
}

function study(rows, options = {}) {
  return buildDcaDrawdownStudy({
    sessions: history(rows),
    evaluationStart: rows[0][0],
    evaluationEnd: rows.at(-1)[0],
    ...options
  });
}

test("the CSV parser uses the dividend-adjusted close and supports newest-first exports", () => {
  assert.deepEqual(parseQqqAdjustedCloseCsv('\uFEFFDate,Close,"Adj Close"\r\n2030-01-03,150,114.3\r\n2030-01-02,200,162'), [
    { date: "2030-01-02", adjustedClose: 162 },
    { date: "2030-01-03", adjustedClose: 114.3 }
  ]);
  assert.throws(() => parseQqqAdjustedCloseCsv("Date,Close\n2030-01-02,100"), /Adj Close/);
  assert.throws(() => study([["2030-01-02", 0], ["2030-01-03", 90]]), /adjusted QQQ closes/);
});

test("contributions match; a selloff buys at the next close without borrowing or double dipping", () => {
  const result = study([
    ["2030-01-02", 100], ["2030-01-03", 75], ["2030-01-04", 78], ["2030-01-07", 88],
    ["2030-02-01", 90], ["2030-02-04", 75], ["2030-02-05", 70]
  ]);
  const { strategies, opportunities } = result;
  assert.deepEqual(opportunities.map((x) => x.levels), [[15, 20]]);
  assert.deepEqual(strategies.add15And20.fills, [
    { signalDate: "2030-01-03", buyDate: "2030-01-04", level: 20, amount: 200, price: 78 }
  ]);
  for (const strategy of Object.values(strategies)) assert.equal(strategy.contributed, 2000);
  assert.equal(strategies.reserveOnly.endingCash, 400);
  assert.equal(strategies.add15And20.endingCash, 200);
});

test("a new episode requires the old close high and final-session signals remain unfilled", () => {
  const { strategies, opportunities } = study([
    ["2030-01-02", 100], ["2030-01-03", 85], ["2030-01-04", 85], ["2030-01-07", 100], ["2030-01-08", 80]
  ]);
  assert.deepEqual(opportunities.map(({ date, buyDate, levels }) => [date, buyDate, levels]), [
    ["2030-01-03", "2030-01-04", [15]], ["2030-01-08", null, [15, 20]]
  ]);
  assert.equal(strategies.add15And20.fills.length, 1);
});

test("unused reserve is invested next January rather than silently dropped from wealth", () => {
  const { strategies } = study([["2030-12-02", 100], ["2030-12-31", 100], ["2031-01-02", 100]]);
  assert.equal(strategies.add15And20.endingCash, 200);
  assert.equal(strategies.add15And20.endingWealth, 2000);
  assert.equal(strategies.add15And20.endingUnits, 18);
});

test("the maximum drawdown excludes contributions", () => {
  const { strategies } = study([["2030-01-02", 100], ["2030-02-01", 50]]);
  assert.equal(strategies.dca.endingWealth, 1500);
  assert.equal(strategies.dca.maxDrawdownPercent, -50);
});

function portfolio(rows, parameters = {}) {
  return {
    qqqContributionPercent: 50,
    maxEpisodeExtra: 1000,
    maxNasdaqWeightPercent: 40,
    otherSessions: rows.map(([date]) => ({ date, adjustedClose: 100 })),
    ...parameters
  };
}

test("concentration is sized against portfolio value including the reserve", () => {
  const options = { availableCash: 200, trancheLimit: 125, episodeRemaining: 80, nasdaqValue: 570,
    portfolioValue: 1000, maxNasdaqWeightPercent: 60 };
  assert.equal(getExtraBuyAllowance(options).amount, 30);
  assert.equal(getExtraBuyAllowance({ ...options, nasdaqValue: 620 }).amount, 0);
  assert.equal(getExtraBuyAllowance({ ...options, episodeRemaining: 10 }).amount, 10);
  assert.throws(() => getExtraBuyAllowance({ ...options, nasdaqValue: 950 }), /Invalid values/);
});

test("existing episode spending and the value gap cap the amount before concentration", () => {
  const inputs = { availableCash: 200, trancheLimit: 150, episodeBudget: 500, episodeSpent: 440,
    nasdaqValue: 570, portfolioValue: 1000, maxNasdaqWeightPercent: 60, targetNasdaqValue: 620 };
  const result = getExtraBuyAllowance(inputs);
  assert.equal(result.episodeRemaining, 60);
  assert.equal(result.beforeValueGap, 60);
  assert.equal(result.valueGap, 50);
  assert.equal(result.amount, 30);
  assert.equal(result.withheldByConcentration, 20);
  assert.equal(getExtraBuyAllowance({ ...inputs, episodeSpent: 510 }).amount, 0);
  assert.equal(getExtraBuyAllowance({ ...inputs, targetNasdaqValue: 560 }).withheldByConcentration, 0);
  assert.throws(() => getExtraBuyAllowance({ ...inputs, episodeRemaining: 200 }), /Invalid values/);
  assert.throws(() => getExtraBuyAllowance({ ...inputs, episodeSpent: undefined }), /Invalid values/);
});

test("the optional target path advances with contributions and does not change the existing arms", () => {
  const rows = [["2030-01-02", 100], ["2030-01-03", 85], ["2030-01-04", 86],
    ["2030-02-01", 83], ["2030-02-04", 80], ["2030-02-05", 79]];
  const base = study(rows, { portfolio: portfolio(rows) });
  const candidate = study(rows, { portfolio: portfolio(rows, { valuePath: { initialTargetValue: 0, monthlyTargetIncrease: 395 } }) });
  const guarded = candidate.strategies.addWithValueGap;
  assert.deepEqual(guarded.decisions.map(({ targetNasdaqValue }) => targetNasdaqValue), [395, 790]);
  assert.equal(guarded.gates.valueGapReductions, 2);
  assert.equal(guarded.decisions[0].withheldByConcentration, 13);
  assert.ok(Math.abs(guarded.gates.concentrationReducedAmount - guarded.decisions.reduce((sum, row) =>
    sum + (row.amount > 0 ? row.withheldByConcentration : 0), 0)) < 1e-9);
  assert.equal(guarded.fills[0].amount, 127);
  assert.equal(guarded.contributed, base.strategies.dca.contributed);
  assert.deepEqual(candidate.strategies.dca, base.strategies.dca);
  assert.deepEqual(candidate.strategies.addWithConcentrationCap, base.strategies.addWithConcentrationCap);
});

test("reports withheld cash only at the gate that withheld it", () => {
  const rows = [["2030-01-02", 100], ["2030-01-03", 85], ["2030-01-04", 85]];
  const { strategies } = study(rows, {
    portfolio: portfolio(rows, {
      initialNasdaqValue: 12000, maxNasdaqWeightPercent: 70,
      valuePath: { initialTargetValue: 0, monthlyTargetIncrease: 300 }
    })
  });
  assert.equal(strategies.addWithConcentrationCap.gates.concentrationBlockedAmount, 200);
  assert.equal(strategies.addWithValueGap.gates.valueGapBlocks, 1);
  assert.equal(strategies.addWithValueGap.gates.concentrationBlocks, 0);
  assert.equal(strategies.addWithValueGap.gates.concentrationBlockedAmount, 0);
  assert.throws(() => study(rows, { portfolio: portfolio(rows, { valuePath: {} }) }), /monthlyTargetIncrease/);
});

test("amount is fixed using signal-day closes, not the next close", () => {
  const run = (fillPrice) => {
    const rows = [["2030-01-02", 100], ["2030-01-03", 85], ["2030-01-04", fillPrice]];
    return study(rows, { portfolio: portfolio(rows) });
  };
  const high = run(120);
  const low = run(50);
  for (const result of [high, low]) {
    const guarded = result.strategies.addWithConcentrationCap;
    assert.equal(guarded.fills[0].amount, 127);
    assert.equal(guarded.fills[0].signalDate, "2030-01-03");
    assert.equal(guarded.fills[0].buyDate, "2030-01-04");
    assert.equal(guarded.gates.concentrationReductions, 1);
    for (const rest of Object.values(result.strategies)) assert.equal(rest.contributed, 1000);
  }
  assert.equal(high.strategies.addWithConcentrationCap.gates.fillsAboveCapAfterPriceMove, 1);
  assert.equal(low.strategies.addWithConcentrationCap.gates.fillsAboveCapAfterPriceMove, 0);
});

test("episode budget survives the calendar rollover and is separate from the concentration guard", () => {
  const rows = [["2029-12-03", 100], ["2029-12-04", 85], ["2029-12-05", 86],
    ["2030-01-02", 83], ["2030-01-03", 80], ["2030-01-04", 79]];
  const { strategies } = study(rows, { portfolio: portfolio(rows, { maxEpisodeExtra: 100, maxNasdaqWeightPercent: 100 }) });
  assert.equal(strategies.add15And20.fills.length, 2);
  assert.equal(strategies.addWithEpisodeBudget.fills.length, 1);
  assert.equal(strategies.addWithEpisodeBudget.fills[0].amount, 100);
  assert.equal(strategies.addWithEpisodeBudget.gates.episodeBudgetBlocks, 1);
  assert.equal(strategies.addWithEpisodeBudget.gates.concentrationBlocks, 0);
});

test("a concentrated starting portfolio blocks only the extra and does not sell existing holdings", () => {
  const rows = [["2030-01-02", 100], ["2030-01-03", 85], ["2030-01-04", 85]];
  const settings = portfolio(rows, { initialNasdaqValue: 12000, maxNasdaqWeightPercent: 70 });
  const { strategies } = study(rows, { portfolio: settings });
  const guarded = strategies.addWithConcentrationCap;
  assert.equal(guarded.gates.concentrationBlocks, 1);
  assert.equal(guarded.fills.length, 0);
  assert.equal(guarded.endingUnits, 123);
  assert.equal(guarded.endingCash, 200);
  assert.ok(guarded.endingNasdaqWeightPercent > 70);
  assert.throws(() => study(rows, { portfolio: { ...settings, otherSessions: settings.otherSessions.slice(1) } }), /Missing diversifier close/);
});

test("zero reserve allows directing all new cash away from Nasdaq without selling it", () => {
  const rows = [["2030-01-02", 100], ["2030-01-03", 110], ["2030-02-01", 120]];
  const settings = portfolio(rows, { qqqContributionPercent: 0, initialNasdaqValue: 1000 });
  const { strategies } = study(rows, { reservePercent: 0, portfolio: settings });
  assert.equal(strategies.dca.contributed, 2000);
  assert.equal(strategies.dca.endingUnits, 10);
  assert.equal(strategies.dca.endingCash, 0);
  assert.equal(strategies.dca.endingWealth, 3200);
  assert.equal(strategies.dca.endingNasdaqWeightPercent, 37.5);
});
