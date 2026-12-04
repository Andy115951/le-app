const assert = require("node:assert/strict");
const test = require("node:test");
const { buildCashControl } = require("../lib/qdii-southern-cash-control");

const order = (lag, valueCents, maxDrawdownPercent = 0) => ({
  trace: lag ? [50, ...Array(lag - 1).fill(0), 50] : [100],
  investedCents: 100, valueCents, risk: { maxDrawdownPercent }
});
const win = (date, mark, dip, dual) => ({
  day: { date }, mark, outcomes: { earliest: order(0, 100), dip3: dip, dual3: dual }
});

test("calibrate from previously settled fills only and freeze the lag for the test year", () => {
  const windows = [
    win("2024-10-01", "2024-11-07", order(1, 20), order(2, 500)),
    win("2024-12-20", "2025-01-30", order(3, 180), order(3, 190)),
    win("2025-08-01", "2025-09-08", order(3, 102, 4), order(1, 98, 7)),
    win("2025-10-01", "2025-11-10", order(3, 999, 8), order(1, 999, 3))
  ];
  const calls = [];
  const [fold] = buildCashControl({ windows, budgetCents: 100, maxLag: 3, replay: ({ day }, lag, withRisk) => {
    calls.push([day.date, lag, withRisk]);
    if (day.date === "2025-10-01") return { investedCents: 99 };
    return order(lag, 100 + lag, 6);
  } });
  assert.equal(fold.trainingArrivals, 1);
  assert.equal(fold.latestTrainingMark, "2024-11-07");
  assert.equal(fold.testingArrivals, 2);
  assert.deepEqual(calls.filter(([, , withRisk]) => !withRisk), [0, 1, 2, 3, 0, 1, 2, 3]
    .map((lag) => ["2024-10-01", lag, false]));
  assert.deepEqual(calls.filter(([, , withRisk]) => withRisk),
    [["2025-08-01", 1, true], ["2025-10-01", 1, true], ["2025-08-01", 2, true], ["2025-10-01", 2, true]]);
  const { dip3, dual3 } = fold.policies;
  assert.deepEqual(dip3.calibration, { fixedWaitSessions: 1, signalFillDays: 0.5, fixedFillDays: 0.5 });
  assert.equal(dip3.test.matchedArrivals, 1);
  assert.equal(dip3.test.excludedUnequalPrincipal, 1);
  assert.equal(dip3.test.terminalSignalMinusFixedPoints, 1);
  assert.equal(dip3.test.drawdownImprovementVsFixedPoints, 2);
  assert.equal(dual3.calibration.fixedWaitSessions, 2);
  assert.equal(dual3.test.drawdownImprovementVsFixedPoints, -1);
});

test("a missing previous calendar year is not replaced with older or test data", () => {
  const windows = [win("2024-10-01", "2024-11-07", order(0, 100), order(0, 100)),
    win("2026-10-01", "2026-11-07", order(0, 100), order(0, 100))];
  const [fold] = buildCashControl({ windows, budgetCents: 100, maxLag: 1,
    replay: () => assert.fail("No valid calibration cohort") });
  assert.equal(fold.trainingYear, "2025");
  assert.deepEqual(fold.policies, { dip3: null, dual3: null });
});
