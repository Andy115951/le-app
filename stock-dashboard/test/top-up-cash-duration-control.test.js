const assert = require("node:assert/strict");
const test = require("node:test");
const { balancedLags, cashProfile, fitCashDuration, compareCashDuration } = require("../lib/top-up-cash-duration-control");

test("precommitted lot schedule is prefix-stable and cumulative high lags follow training weight", () => {
  const mix = [{ lag: 1, weight: 0.7 }, { lag: 4, weight: 0.3 }];
  const calendar = balancedLags(mix, 30);
  for (let end = 1; end <= 30; end++) {
    const prefix = calendar.slice(0, end);
    assert.deepEqual(prefix, balancedLags(mix, end));
    assert.equal(prefix.filter((n) => n === 4).length, Math.round(end * 0.3));
  }
  assert.deepEqual(balancedLags([{ lag: 2, weight: 1 }], 4), [2, 2, 2, 2]);
});

test("matched control is calibrated on past fills only and its fixed calendar can lose on the same queue", () => {
  const protocol = { budgetCents: 400, reservePercent: 50, purchaseFeeBps: 0 };
  const fixture = (year, firstLateNav, secondLateNav) => Array.from({ length: 12 }, (_, i) => ({
    i, date: new Date(Date.UTC(year, 0, i + 1)).toISOString().slice(0, 10), deposit: i % 6 === 0,
    minOrderCents: 100, headroom: 400, nav: i === 1 ? firstLateNav : i === 7 ? secondLateNav : 10
  }));
  const train = fixture(2030, 10, 10), testPlan = fixture(2031, 12, 8), lags = [0, 1];
  const fit = fitCashDuration(train, protocol, lags);
  assert.deepEqual(fit, fitCashDuration(fixture(2030, 1, 99), protocol, lags));
  assert.equal(fit.signalCashDays, fit.fixedCashDays);
  const holdout = compareCashDuration(fit, testPlan, protocol, lags, { includeBalanced: true });
  assert.equal(holdout.principalCents, 800);
  assert.equal(holdout.balanced.status, "priced");
  assert.equal(holdout.balanced.signalMinusCashDays, 0);
  assert.equal(holdout.balanced.changedFromSignal, 2);
  assert.ok(holdout.balanced.edgeVsEarliestPercent < 0);
  assert.ok(holdout.sequentialEdgeVsEarliestPercent > 0);
  const early = cashProfile(testPlan, protocol, [0, 0]).terminalCents;
  const margin = ([first, second]) => (cashProfile(testPlan, protocol, [first, second]).terminalCents -
    cashProfile(testPlan, protocol, [1, 0]).terminalCents) / early * 100;
  assert.ok(Math.abs(holdout.balanced.worstRevertOnePoints - Math.min(margin([0, 0]), margin([1, 1]))) < 1e-8);
  assert.throws(() => compareCashDuration(fit, train, protocol, lags), /must precede/);
});
