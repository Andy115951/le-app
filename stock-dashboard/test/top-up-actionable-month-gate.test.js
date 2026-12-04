const test = require("node:test");
const assert = require("node:assert/strict");
const { fitActionableMonthGate, pickMonthGateRelease } = require("../lib/top-up-actionable-month-gate");

const synthetic = (date, mark, x, win, late = false) => ({
  date, mark, x: [x], y: [0, late ? -0.1 : 0.1, win ? 0.25 : -0.25, -0.4]
});

test("month eligibility uses the same positive lag in both lanes and a held-out training cutoff", () => {
  const years = [2015, 2016, 2017, 2018, 2019, 2020];
  const samples = (late) => years.flatMap((year) => Array.from({ length: 10 }, (_, i) => {
    const mm = String(i + 1).padStart(2, "0");
    return synthetic(`${year}-${mm}-0${late ? 4 : 3}`, `${year}-${mm}-24`, i - 4.5, i >= 6, late);
  }));
  const early = samples(false), late = samples(true);
  const gate = fitActionableMonthGate(early, late);
  assert.equal(gate.trainingLots, 60);
  assert.equal(gate.historicalBothPositive, 24);
  assert.equal(gate.thresholdMonths, 12);
  assert.equal(gate.thresholdPositiveMonths, 12);
  assert.equal(gate.fixedLag, 3);
  assert.equal(gate.choose([-100], "fixed"), 0);
  assert.equal(gate.choose([100], "fixed"), 3);
  assert.equal(gate.choose([100], "dynamic"), 3);
  assert.equal(gate.choose([-100], "fixed", true), 0);
  assert.equal(gate.choose([100], "fixed", true), 3);
  assert.equal(gate.rankedDiagnostic.thresholdMonths, gate.rankedDiagnostic.thresholdPositiveMonths);

  const crossEarly = synthetic("2020-12-28", "2021-02-01", -1000, true);
  const crossLate = synthetic("2020-12-29", "2021-02-02", -1000, true, true);
  const purged = fitActionableMonthGate([...early, crossEarly], [...late, crossLate]);
  assert.equal(purged.excludedCrossYearLots, 1);
  assert.equal(purged.cutoff, gate.cutoff);
  assert.equal(purged.fixedLag, gate.fixedLag);
});

test("a gated wait is measured from the actual lane's first differing fill", () => {
  const days = Array.from({ length: 9 }, (_, i) => ({ date: `2024-01-${String(5 + i).padStart(2, "0")}`,
    headroom: 20000, minOrderCents: 100 }));
  const anchor = { date: "2024-01-04" };
  const options = { days, anchor, protocol: { reservePercent: 50 }, lot: 80000, mode: "fixed",
    fit: { choose: () => 3 }, featureAt: (row) => { assert.equal(row, anchor); return []; } };
  assert.equal(pickMonthGateRelease(options), 5);
  assert.throws(() => pickMonthGateRelease({ ...options, anchor: { date: "2024-01-06" } }), /pre-cutoff snapshot/);
});
