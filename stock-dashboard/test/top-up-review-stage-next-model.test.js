const assert = require("node:assert/strict");
const { test } = require("node:test");
const { NEXT_MODEL_RULES, INTERACTION_NEXT_MODEL_RULES, prepareNextModel, preparePairedNextModel, prepareVolatilityNextModel,
  volatilityNextContrasts, interactionInputs, auditNextForecastLabels } =
  require("../lib/top-up-review-stage-next-model");
const { simulateFillSignal } = require("../lib/top-up-review-stage-fill-signal");

test("fixed and annual next-entry forecasts do not use prices from their decision day or later", () => {
  const market = Array.from({ length: 2400 }, (_, i) => ({
    date: new Date(Date.UTC(2010, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100 + i / 100 + Math.sin(i / 17)
  }));
  const i = market.findIndex(({ date }) => date === "2015-01-01");
  const rows = [{ date: market[i].date, priorCloseDate: market[i - 1].date }];
  const first = prepareNextModel(market);
  const forecasts = first.annotate(rows)[0].nextEntryForecasts;
  assert.ok(Object.values(forecasts).length === 4 && Object.values(forecasts).every(Number.isFinite));
  assert.equal(first.diagnostics().fixed.lastMark, "2014-12-31");
  assert.equal(first.diagnostics().years[2015].lastMark, "2014-12-31");
  const changed = prepareNextModel(market.map((row, j) => j < i ? row : { ...row, adjustedClose: row.adjustedClose * 10 }));
  assert.deepEqual(changed.annotate(rows)[0].nextEntryForecasts, forecasts);
  assert.throws(() => first.annotate([{ date: rows[0].date, priorCloseDate: rows[0].date }]), /strictly prior/);
});

test("a next-entry forecast waits only above its net gain hurdle and still respects the capacity floor", () => {
  const rule = NEXT_MODEL_RULES.find(({ id }) => id === "nextModel:fixed:10:50");
  const trial = (forecast, room) => simulateFillSignal([forecast, undefined].map((value, i) => ({
    date: `2029-01-0${i + 1}`, nav: 2, headroom: 100, minOrderCents: 1, nextEntryForecasts: { fixed: value },
    nextCapacityFloor: { room, minOrderCents: 1 }
  })), [100, 0], new Set([0]), rule, 10);
  assert.deepEqual(trial(undefined, 100).amounts, [100, 0]);
  assert.deepEqual(trial(0.1, 100).amounts, [100, 0]);
  assert.deepEqual(trial(0.11, 49).amounts, [100, 0]);
  assert.deepEqual(trial(0.11, 50).amounts, [50, 50]);
});

test("paired NAV training shares index dates and does not use labels inside the publication buffer", () => {
  const market = Array.from({ length: 2300 }, (_, i) => ({
    date: new Date(Date.UTC(2010, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100 + i / 100 + Math.sin(i / 17)
  }));
  const nav = market.slice(365).map((row, i) => ({ date: row.date, priorCloseDate: market[i + 364].date,
    nav: 2 + i / 10000 + Math.cos(i / 7) / 100 }));
  const d = nav.find(({ date }) => date === "2015-01-01");
  const control = preparePairedNextModel(market, nav);
  const predictions = control.annotate([d])[0].nextEntryForecasts;
  const { fixed, years } = control.diagnostics();
  assert.equal(fixed.labelCeiling, "2014-12-18");
  assert.equal(fixed.lastMark, "2014-12-17");
  assert.deepEqual(years[2015], fixed);
  assert.notEqual(predictions.fixedNav, predictions.fixedIndex);
  const changed = preparePairedNextModel(market, nav.map((row) =>
    row.date < fixed.labelCeiling ? row : { ...row, nav: row.nav * 100 }));
  assert.deepEqual(changed.annotate([d])[0].nextEntryForecasts, predictions);
  const earlier = preparePairedNextModel(market, nav.map((row, i) =>
    i === 10 ? { ...row, nav: row.nav * 2 } : row)).annotate([d])[0].nextEntryForecasts;
  assert.equal(earlier.fixedIndex, predictions.fixedIndex);
  assert.notEqual(earlier.fixedNav, predictions.fixedNav);
});

test("matched volatility features never use VXN dated on or after the forecast date", () => {
  const market = Array.from({ length: 5500 }, (_, i) => new Date(Date.UTC(2001, 0, i + 1)))
    .filter((d) => d.getUTCDay() > 0 && d.getUTCDay() < 6)
    .map((d, i) => ({ date: d.toISOString().slice(0, 10), adjustedClose: 100 + i / 100 + Math.sin(i / 17) }));
  const nav = market.map((row, i) => ({ date: row.date, priorCloseDate: market[i - 1]?.date,
    nav: 2 + i / 10000 + Math.cos(i / 7) / 100 })).filter(({ date }) => date >= "2011-01-01");
  const observations = market.map(({ date }, i) => ({ date, value: 24 + Math.sin(i / 19) }));
  const d = nav.find(({ date }) => date >= "2015-01-02");
  const model = prepareVolatilityNextModel(market, nav, observations);
  const forecast = model.annotate([d])[0].nextEntryForecasts;
  assert.equal(Object.keys(forecast).length, 10);
  const laterChange = prepareVolatilityNextModel(market, nav, observations.map((row) =>
    row.date < d.date ? row : { ...row, value: row.value * 100 }));
  assert.deepEqual(laterChange.annotate([d])[0].nextEntryForecasts, forecast);
  const missing = prepareVolatilityNextModel(market, nav, observations.filter(({ date }) => date !== d.priorCloseDate));
  assert.deepEqual(missing.annotate([d])[0].nextEntryForecasts, {});
});

test("the volatility contrast subtracts the price model on the same cutoff before minimizing", () => {
  const a = "volatilityNext:fixedVxn1:0:50", b = "volatilityNext:fixedPrice:0:50";
  const row = {
    episode: "example", reviewIdentity: "15:example", status: "matched", mark: "settled", entries: ["entry"], stages: [15],
    fundedPrincipalCents: 100, laneBaselineUnits: [1, 1, 1, 1],
    lanes: Array.from({ length: 4 }, () => ({ "fixed:0:0:0:0": 0 })),
    fillSignalPaths: [[4, 6], [1, 0]].map(([vxn, price]) => ({
      earliest: { edgePercent: 0 }, [a]: { edgePercent: vxn, amounts: [40, 60] },
      [b]: { edgePercent: price, amounts: price ? [60, 40] : [40, 60] }
    }))
  };
  const result = volatilityNextContrasts({ fund: [row] }, [a, b]).fund[a];
  assert.equal(result.price, b);
  assert.equal(result.normal.weakestPercent, -2);
  assert.equal(result.oneRoundRestored.weakestPercent, -2);
  assert.equal(result.comparedOrderPaths, 2);
  assert.equal(result.changedOrderPaths, 1);
});

test("nonlinear price control is unchanged by VXN values and the deep-drawdown interaction is anchored", () => {
  const price = [-2, 4, -7, 3, 20];
  const [control, high, low] = interactionInputs(price, [90, 10]);
  assert.deepEqual(control, [...price, 2, 4, 5, -40, 80]);
  assert.deepEqual(high.slice(0, control.length), control);
  assert.deepEqual(low.slice(0, control.length), control);
  assert.deepEqual(high.slice(-5), [90, 10, -0.8, 1.6, 2]);
  assert.deepEqual(low.slice(-5), [10, 0, 0.8, -1.6, -2]);
  assert.equal(interactionInputs([-2, 4, -7, 3, 15], [90])[1].at(-1), 0);
  assert.equal(INTERACTION_NEXT_MODEL_RULES.length, 90);
  assert.ok(INTERACTION_NEXT_MODEL_RULES.every(({ headroomGate }) => headroomGate === "strict"));
});

test("daily forecast validation preserves matched dates and cannot use one lucky year as durable gain", () => {
  const keys = [...new Set(INTERACTION_NEXT_MODEL_RULES.map(({ forecastKey }) => forecastKey))];
  const rows = [
    { date: "2028-12-29", nav: 2, forecastDepth: 16 },
    { date: "2029-01-02", nav: 1, forecastDepth: 14 },
    { date: "2029-01-03", nav: 2, forecastDepth: 16 },
    { date: "2029-01-04", nav: 2, forecastDepth: 18 }
  ];
  const annotate = (xs) => xs.map((row, i) => ({ ...row, nextEntryForecasts: Object.fromEntries(keys.map((key) =>
    [key, key === "fixedVxn1" && i === 0 ? 1 : 0])) }));
  const result = auditNextForecastLabels({ fund: rows }, annotate, 0).fund;
  assert.equal(result.allDays.count, 3);
  assert.equal(result.deepDays.count, 2);
  assert.equal(result.allDays.metrics.fixedVxn1.waits, 1);
  assert.equal(result.allDays.metrics.fixedVxn1.equalYearIncrementalEdge, 50);
  assert.equal(result.allDays.metrics.fixedVxn1.equalYearIncrementalWithBestYearRestored, 0);
  assert.equal(result.allDays.metrics.fixedVxn1.yearsWithLowerRmseThanPrice, 1);
  assert.equal(result.allDays.metrics.fixedPrice.meanNetEdge, 0);
});
