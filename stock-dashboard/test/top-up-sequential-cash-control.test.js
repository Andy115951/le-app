const assert = require("node:assert/strict");
const test = require("node:test");
const { cashProfile, calibrateCashMix, fitSequentialCashControl, compareSequentialCashControl } = require("../lib/top-up-sequential-cash-control");

const protocol = { budgetCents: 400, reservePercent: 50, purchaseFeeBps: 0 };
const fixture = (year, downNav, upNav) => Array.from({ length: 12 }, (_, i) => ({ i,
  date: new Date(Date.UTC(year, 0, i + 1)).toISOString().slice(0, 10), deposit: i % 6 === 0,
  headroom: i === 0 ? 0 : 400, minOrderCents: 100, label: i < 6 ? "down" : "notDown", nav: i === 1 ? downNav : i === 7 ? upNav : 10 }));
const model = { rules: Array.from({ length: 5 }, (_, i) => ({ down: { wait: i < 2 }, notDown: { wait: i < 1 } })) };
const direction = ({ label }) => label;

test("duration uses actual fills and excludes unmatched principal", () => {
  const plan = fixture(2030, 10, 10);
  assert.equal(cashProfile(plan, protocol, [0, 0]).cashDays, 0.5);
  assert.equal(cashProfile(plan, protocol, [1, 0]).cashDays, 0.5);
  assert.equal(cashProfile(plan, protocol, [2, 0]).cashDays, 0.75);
  assert.equal(cashProfile(plan.map((day) => ({ ...day, headroom: 0 })), protocol, [0, 0]), null);
});

test("match exposure with deterministic ties and never choose weights from valuation", () => {
  const points = [{ lag: 0, cashDays: 0 }, { lag: 1, cashDays: 0 }, { lag: 4, cashDays: 2 }];
  assert.deepEqual(calibrateCashMix(0, points), [{ lag: 0, weight: 1 }]);
  assert.deepEqual(calibrateCashMix(1, points), [{ lag: 0, weight: 0.5 }, { lag: 4, weight: 0.5 }]);
  assert.equal(calibrateCashMix(3, points), null);
  const fit = fitSequentialCashControl(fixture(2030, 10, 10), model, direction, protocol);
  assert.deepEqual(fit, fitSequentialCashControl(fixture(2030, 1, 25), model, direction, protocol));
  assert.equal(fit.signalCashDays, fit.fixedCashDays);
  const result = compareSequentialCashControl(fit, fixture(2031, 1, 25), model, direction, protocol);
  assert.equal(result.status, "priced");
  assert.equal(result.principalCents, 800);
  assert.ok(Math.abs(result.signalMinusFixedCashDays) < 1e-10);
  assert.throws(() => compareSequentialCashControl(fit, fixture(2030, 1, 25), model, direction, protocol), /precede every evaluation/);
});
