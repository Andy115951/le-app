const test = require("node:test");
const assert = require("node:assert/strict");
const { compareTailDates } = require("../lib/nq-tail-date-placebo");

const event = (date, release, edge, lag = 1, amount = 400) => ({ date, release, edge, lag, amount });

test("Match funded amount and lag in the same year, optionally keeping the actual calendar gap", () => {
  const a = event("2030-01-02", "2030-01-03", 0.1);
  const b = event("2030-01-05", "2030-01-08", 0.3);
  const c = event("2030-01-09", "2030-01-10", -0.1);
  const menu = [a, b, c, event("2031-01-02", "2031-01-03", 99),
    event("2030-02-01", "2030-02-02", 99, 1, 500)];
  const open = compareTailDates({ observations: [a], menu, matchCalendar: false });
  assert.equal(open.alternatives, 2);
  assert.equal(open.strictlyBetter, 1);
  assert.ok(Math.abs(open.observedMinusMeanPoints) < 1e-8);
  const calendar = compareTailDates({ observations: [a], menu, matchCalendar: true });
  assert.equal(calendar.alternatives, 1);
  assert.equal(calendar.strictlyWorse, 1);
  assert.equal(calendar.observedMinusMeanPoints, 0.2);
});

test("Two different lags cannot use the same tail twice and identical transfers are unordered", () => {
  const a = event("2030-01-02", "2030-01-03", 0.1);
  const b = event("2030-02-02", "2030-02-03", 0.1);
  const c = event("2030-03-02", "2030-03-03", 0.1);
  assert.equal(compareTailDates({ observations: [a, b], menu: [a, b, c] }).alternatives, 2);
  const long = event("2030-02-02", "2030-02-04", 0.2, 2);
  const sameTailLong = event("2030-01-02", "2030-01-04", 10, 2);
  const result = compareTailDates({ observations: [a, long], menu: [a, b, long, sameTailLong] });
  assert.equal(result.alternatives, 1);
  assert.equal(result.strictlyBetter, 1);
});

test("A menu with no other date does not claim a signal advantage", () => {
  const a = event("2030-01-02", "2030-01-03", 0.1);
  const out = compareTailDates({ observations: [a], menu: [a] });
  assert.equal(out.status, "no_other_matched_dates");
  assert.equal(out.meanAlternativeEdgePercent, null);
  assert.throws(() => compareTailDates({ observations: [a], menu: [] }), /original tail actions/);
});
