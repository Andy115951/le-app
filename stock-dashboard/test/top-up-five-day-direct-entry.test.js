const assert = require("node:assert/strict");
const { test } = require("node:test");
const { trainingLots, fitDirectEntryYear, directEntryChoices, buildPrequentialForecasts,
  calibrateForecasts, evaluateDirectEntry } = require("../lib/top-up-five-day-direct-entry");

const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
const x = { price: [0, 0, 0, 0], withRelative: [0, 0, 0, 0, 0, 0] };
const rowsFrom = (navs) => navs.map((nav, index) =>
  ({ nav, index, headroom: 1000, date: `2024-01-${String(index + 1).padStart(2, "0")}` }));
const featureMap = (...dates) => new Map(dates.map((date) => [date, x]));
const model = (n, intercepts) => ({ center: Array(n).fill(0), scale: Array(n).fill(1), intercepts,
  coefficients: intercepts.map(() => Array(n).fill(0)) });
const book = (intercepts) => ({ price: model(x.price.length, intercepts), withRelative: model(x.withRelative.length, intercepts) });

test("direct-entry labels match funded principal and charge only fills shifted from day zero", () => {
  const rows = rowsFrom([2, 1, 2, 2, 2, 2, 2, 2, 2]);
  const features = featureMap(rows[0].date);
  const months = [{ deposits: [rows[0]], markIndex: 6 }];
  const [label] = trainingLots(rows, months, features, 1000, protocol);
  assert.equal(label.usableOn, rows[8].date);
  assert.equal(label.y[0], 0);
  assert.ok(Math.abs(label.y[1] - (50 - 100 * 10 / 10010)) < 1e-10);
  assert.ok(Math.abs(label.y[2] + 50 * 10 / 10010) < 1e-10);
  assert.deepEqual(trainingLots(rows.slice(0, 8), months, features, 1000, protocol), []);
  assert.deepEqual(trainingLots(rows.map((r) => ({ ...r, headroom: 99 })), months, features, 1000, protocol), []);
});

test("both direct models refit on the same five-year history using only settled prior-year labels", () => {
  const lot = (year, usableOn, edge = 0.1) =>
    ({ date: `${year}-01-01`, usableOn, features: x, y: [0, edge, 0, 0, 0, 0] });
  const history = [lot(2022, "2022-03-01"), lot(2023, "2023-03-01"), lot(2024, "2024-03-01")];
  const fit = fitDirectEntryYear(history, 2026);
  assert.equal(fit.trainingLots, 3);
  assert.equal(fit.lastUsableOn, "2024-03-01");
  assert.deepEqual(fit.price.trainingYears, fit.withRelative.trainingYears);
  assert.deepEqual(fitDirectEntryYear([...history, lot(2020, "2020-03-01", 100),
    lot(2025, "2026-01-01", 100), lot(2026, "2026-03-01", 100)], 2026), fit);
  assert.equal(fitDirectEntryYear(history.slice(0, 2), 2026), null);
});

test("direct chooser can admit new wait months but respects missing inputs, original gate and margin", () => {
  const fit = book([0, 0.04, 0.08, -1, -1, -1]);
  assert.deepEqual(directEntryChoices(fit, x, false),
    { priceDirect: 2, volDirect: 2, volAmongOriginal: 0, volDirectWithMargin: 0 });
  assert.deepEqual(directEntryChoices(fit, x, true),
    { priceDirect: 2, volDirect: 2, volAmongOriginal: 2, volDirectWithMargin: 0 });
  assert.ok(Object.values(directEntryChoices(fit, null, true)).every((lag) => lag === 0));
  assert.ok(Object.values(directEntryChoices(null, x, true)).every((lag) => lag === 0));
});

test("shared queue reports new waits and loses a positive edge when its only wait is reverted", () => {
  const rows = rowsFrom([2, 1, 2, 2, 2, 2, 2]);
  const input = { rows, deposits: [rows[0]], endIndex: 6, budgetCents: 1000, protocol,
    features: featureMap(rows[0].date), releasesByPolicy: { withRelative: [0] },
    books: new Map([[2024, book([0, 1, 0, 0, 0, 0])]]) };
  const result = evaluateDirectEntry(input);
  assert.equal(result.coveredMonths, 1);
  assert.equal(result.originalCheckpointPercent, 0);
  assert.equal(result.outcomes.volDirect.newWaitMonths, 1);
  assert.equal(result.outcomes.volDirect.movedPrincipalPercent, 50);
  assert.ok(result.outcomes.volDirect.edgePercent > 49);
  assert.equal(result.outcomes.volDirect.worstAtMostOneReversionPercent, 0);
  assert.equal(result.outcomes.volAmongOriginal.edgePercent, 0);
  assert.equal(evaluateDirectEntry({ ...input, books: new Map() }).coveredMonths, 0);
});

test("a calibration forecast uses the winning lag of the prior-years fit, not the realized best lag", () => {
  const label = (year, y) => ({ date: `${year}-01-01`, usableOn: `${year}-03-01`, features: x, y });
  const history = [2021, 2022, 2023].map((year) => label(year, [0, 0.05, -1, 0, 0, 0]));
  const target = label(2024, [0, -2, 100, 0, 0, 0]);
  const observed = buildPrequentialForecasts([...history, target]);
  assert.deepEqual(observed.map(({ date, band, edge }) => [date, band, edge]),
    [[target.date, "lower", -2], [target.date, "lower", -2]]);
  assert.deepEqual(buildPrequentialForecasts([...history, target, label(2025, [0, 0, 0, 0, 0, 0])])
    .filter(({ date }) => date === target.date), observed);
});

test("calibration counts distinct settled months and rejects a gain that disappears without one year", () => {
  const lot = (year, month, edge, day = "01") =>
    ({ date: `${year}-0${month}-${day}`, usableOn: `${year}-0${month}-28`, band: "lower", key: "price", edge });
  const history = [2022, 2023, 2024].flatMap((year) => [1, 2, 3, 4].map((month) => lot(year, month, 0.2)));
  const lower = (rows) => calibrateForecasts(rows, 2026).price.lower;
  const pending = { ...lot(2025, 1, -100), usableOn: "2026-01-01" };
  assert.deepEqual(lower([...history, pending]), lower(history));
  assert.equal(lower(history).permitsWait, true);
  const sparse = history.slice(1), duplicatedMonth = lot(2022, 2, 1, "14");
  assert.equal(lower([...sparse, duplicatedMonth]).months, 11);
  assert.equal(lower([...sparse, duplicatedMonth]).permitsWait, false);
  const fragile = lower(history.map((r) => ({ ...r, edge: r.date.startsWith("2024") ? 1 : -0.2 })));
  assert.ok(fragile.averagePoints > 0);
  assert.ok(fragile.weakestWithoutYearPoints < 0);
  assert.equal(fragile.permitsWait, false);
});

test("a missing passing band abstains; cancellation attribution keeps loss magnitudes", () => {
  const rows = rowsFrom([1, 2, 1, 1, 1, 1, 1]);
  const input = { rows, deposits: [rows[0]], endIndex: 6, budgetCents: 1000, protocol,
    features: featureMap(rows[0].date), releasesByPolicy: { withRelative: [0] },
    books: new Map([[2024, book([0, 1, 0, 0, 0, 0])]]) };
  const calibration = new Map([[2024, { price: { higher: { permitsWait: true } } }]]);
  const { outcomes, controls } = evaluateDirectEntry({ ...input, calibration }).calibration;
  assert.equal(outcomes.priceCalibrated.waitMonths, 1);
  assert.equal(outcomes.volCalibrated.waitMonths, 0);
  for (const arm of [controls.priceDirect, outcomes.priceCalibrated]) {
    assert.equal(arm.waitAttribution.worse, 1);
    assert.equal(arm.waitAttribution.better, 0);
    assert.equal(arm.waitAttribution.harmfulPoints, -arm.edgePercent);
  }
});
