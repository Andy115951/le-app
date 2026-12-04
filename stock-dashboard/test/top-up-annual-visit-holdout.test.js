const test = require("node:test");
const assert = require("node:assert/strict");
const { settledHoldoutYears, auditEarlierAnnualVisits } = require("../lib/top-up-annual-visit-holdout");
const { WAIT, SETTLEMENT } = require("../lib/top-up-pullback-ladder");

const calendar = Array.from({ length: 450 }, (_, index) => ({
  date: new Date(Date.UTC(2020, 0, index + 1)).toISOString().slice(0, 10)
}));
const at = (date, nominal = date) => ({ index: calendar.findIndex((row) => row.date === date), nominal });

test("An annual holdout counts only receipts with the full buffer still inside their nominal year", () => {
  const a = at("2020-11-28"), late = at("2020-12-28"), b = at("2021-01-28");
  const years = settledHoldoutYears(calendar, [a, late, b]);
  assert.deepEqual([...years.keys()], ["2020", "2021"]);
  assert.deepEqual(years.get("2020"), { receipts: [a], start: a.index, end: a.index + 1 + WAIT + SETTLEMENT });
  assert.deepEqual(years.get("2021").receipts, [b]);
  assert.ok(years.get("2020").end < years.get("2021").start);
  assert.throws(() => settledHoldoutYears(calendar, [a, a]), /distinct ordered/);
  assert.throws(() => settledHoldoutYears(calendar, [at("2020-11-28", "2020-11-29")]), /distinct ordered/);
});

test("The older transfer rejects any model trained during its testing years", () => {
  assert.throws(() => auditEarlierAnnualVisits({ signals: { metadata: { through: "2020-01-01" } } }),
    /before the older holdout/);
});
