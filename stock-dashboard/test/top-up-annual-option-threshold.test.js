const test = require("node:test");
const assert = require("node:assert/strict");
const { reservationValues, fitAnnualReservation, compareReservation } = require("../lib/top-up-annual-option-threshold");

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);

test("An additional future opportunity cannot reduce the modeled reservation value", () => {
  const values = reservationValues([{ score: -0.1, weight: 1 }, { score: 0.2, weight: 1 }], 3);
  [0, 0.1, 0.15, 0.175].forEach((n, i) => close(values[i], n));
  const fixed = { baseMarginPoints: 0.1,
    continuationByRemainingMonthCount: reservationValues([{ score: -0.1, weight: 1 }, { score: 0.2, weight: 1 }]),
    flatReservationPoints: 0.1 };
  assert.deepEqual(compareReservation(0.22, "2026-01", fixed), { optionValue: false, flatOptionValue: true });
  assert.deepEqual(compareReservation(0.22, "2026-12", fixed), { optionValue: true, flatOptionValue: true });
  assert.equal(compareReservation(0.1, "2026-12", fixed).optionValue, false);
  assert.throws(() => compareReservation(0.22, "2026-13", fixed), /funded nominal month/);
});

test("Calibration holds out each settled year and excludes a cross-year label", () => {
  const labels = [2015, 2016, 2017, 2018].map((year) => ({
    date: `${year}-06-28`, mark: `${year}-08-04`, x: [0], y: [0, 1]
  }));
  const base = fitAnnualReservation(labels, 0.1);
  assert.deepEqual(fitAnnualReservation([...labels, { date: "2017-12-28", mark: "2018-02-01", x: [0], y: [0, 300] }], 0.1), base);
  assert.equal(base.crossFitRows, 4);
  assert.equal(base.continuationByRemainingMonthCount[0], 0);
  close(base.continuationByRemainingMonthCount[11], 0.9);
  const divergent = labels.map((row, i) => ({ ...row, y: [0, i === 3 ? 4 : 0] }));
  close(fitAnnualReservation(divergent, 0).continuationByRemainingMonthCount[1], 1);
});
