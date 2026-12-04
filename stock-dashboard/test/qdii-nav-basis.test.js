const assert = require("node:assert/strict");
const test = require("node:test");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");

function input() {
  return { from: "2030-03-04", through: "2030-03-08", rows: [
    { date: "2030-03-04", unitNav: 3, cumulativeNav: 3.5 },
    { date: "2030-03-05", unitNav: 3.2, cumulativeNav: null },
    { date: "2030-03-06", unitNav: 2.4, cumulativeNav: 3.7 },
    { date: "2030-03-07", unitNav: 2.7, cumulativeNav: null },
    { date: "2030-03-08", unitNav: 2.8, cumulativeNav: 4.1 }
  ], distributions: [{ date: "2030-03-06", cashPerUnit: 0.8, reportedReturnPercent: 0 }] };
}

test("declared cash is reinvested at ex-date NAV, and cumulative checks bridge missing marks", () => {
  const { series, audit } = prepareQdiiNavBasis(input());
  assert.equal(series[0].nav, 1);
  assert.equal(series[1].nav, series[2].nav);
  assert.ok(Math.abs(series.at(-1).nav - (3.2 / 3) * (2.8 / 2.4)) < 1e-12);
  assert.deepEqual(audit, { from: "2030-03-04", through: "2030-03-08", marks: 5,
    checkedCumulativeRows: 3, missingCumulativeRows: 2, appliedDistributions: 1, checkedDistributionReturns: 1 });
});

test("blank cumulative NAV is allowed explicitly, but zeros, unknown cash and split balances fail", () => {
  const config = input();
  config.rows[1].cumulativeNav = 0;
  assert.throws(() => prepareQdiiNavBasis(config), /positive or explicitly null/);
  config.rows[1].cumulativeNav = null;
  assert.throws(() => prepareQdiiNavBasis({ ...config, distributions: [] }), /does not reconcile/);
  config.rows[2].cumulativeNav = null;
  assert.throws(() => prepareQdiiNavBasis({ ...config, distributions: [] }), /2030-03-08.*does not reconcile/);
  config.distributions[0].splitRatio = 2;
  assert.throws(() => prepareQdiiNavBasis(config), /Invalid or duplicate cash/);
});

test("missing or duplicate ex-dates and incorrect distributions cannot silently change the index", () => {
  const config = input(), [event] = config.distributions;
  assert.throws(() => prepareQdiiNavBasis({ ...config, distributions: [event, event] }), /duplicate/);
  assert.throws(() => prepareQdiiNavBasis({ ...config, distributions: [{ ...event, cashPerUnit: 8 }] }), /does not reconcile/);
  assert.throws(() => prepareQdiiNavBasis({ ...config, distributions: [{ ...event, reportedReturnPercent: -25 }] }), /ex-date return/);
  config.rows.splice(2, 1);
  config.rows.at(-1).cumulativeNav = 3.3;
  assert.throws(() => prepareQdiiNavBasis(config), /matching valuation mark/);
  assert.throws(() => prepareQdiiNavBasis({ ...input(), through: "2030-03-09" }), /exact from\/through/);
});
