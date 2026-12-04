const test = require("node:test");
const assert = require("node:assert/strict");
const { auditDay28Placebo } = require("../lib/top-up-day28-placebo");

test("within-year reassignment preserves delay lengths and uses a common funding denominator", () => {
  const market = Array.from({ length: 500 }, (_, i) => {
    const date = new Date(Date.UTC(2019, 0, i + 1)).toISOString().slice(0, 10);
    return { date, adjustedClose: date === "2020-01-28" ? 98 : 100 };
  });
  const values = { "2020-01-29": 0.5, "2020-02-19": 2, "2020-02-29": 0.8, "2020-03-21": 1.25 };
  const nav = market.filter(({ date }) => date >= "2020-01-01" && date <= "2020-03-27")
    .map(({ date }) => ({ date, nav: values[date] ?? 1 }));
  const report = auditDay28Placebo({ market, navs: [nav, nav], from: "2020-01-01", through: "2020-03-27",
    payday: 28, thresholdBps: 100, trials: 1000 });
  assert.deepEqual(report.fundingMonths, ["2020-01", "2020-02"]);
  assert.equal(report.delayedLots, 2);
  assert.equal(report.mark, "2020-03-26");
  for (const control of [report.reassignAllWithinYear, report.sameDelayedMonthsWithinYear]) {
    assert.equal(control.movableLots, 2);
    assert.deepEqual(control.byFund[0], control.byFund[1]);
    assert.equal(control.byFund[0].actualPercent, 20);
    assert.equal(control.byFund[0].expectedBlindPercent, 6.875);
    assert.equal(control.halfLotCalendarDaysPerContribution.actual, control.halfLotCalendarDaysPerContribution.fixedMix);
    assert.equal(control.allAtLeastActual, control.byFund[0].atLeastActual);
    assert.ok(control.allAtLeastActual > 0 && control.allAtLeastActual < control.trials);
  }
});

test("no eligible swaps cannot manufacture a timing edge", () => {
  const calendar = Array.from({ length: 445 }, (_, i) => ({ date: new Date(Date.UTC(2019, 0, i + 1)).toISOString().slice(0, 10) }));
  const market = calendar.map((row, i) => ({ ...row, adjustedClose: 100 + i }));
  const rows = calendar.filter(({ date }) => date >= "2020-01-01").map(({ date }) => ({ date, nav: 1 }));
  const options = { market, navs: [rows], from: "2020-01-01", through: rows.at(-1).date, payday: 28,
    thresholdBps: 100, trials: 100 };
  const { reassignAllWithinYear: control } = auditDay28Placebo(options);
  assert.equal(control.movableLots, 0);
  assert.equal(control.byFund[0].actualMinusBlindPoints, 0);
  assert.equal(control.allAtLeastActual, 100);
  assert.throws(() => auditDay28Placebo({ ...options, navs: [rows, rows.slice(1)] }), /matched/);
});
