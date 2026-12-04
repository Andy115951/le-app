const assert = require("node:assert/strict");
const { test } = require("node:test");
const { auditSixtyMonthStudy, sixtyMonthWindows } = require("../lib/top-up-five-day-sixty-month");

function fixture(count) {
  const rows = [], months = [];
  for (let i = 0; i < count; i++) {
    const start = rows.length;
    for (let day = 1; day <= 22; day++) rows.push({ date: new Date(Date.UTC(2016, i, day)).toISOString().slice(0, 10),
      nav: 1, index: rows.length, headroom: 1000 });
    months.push({ start: rows[start].date, deposits: [0, 3, 12].map((j) => rows[start + j]), markIndex: start + 20 });
  }
  return { rows, months };
}

test("five-year windows require 60 complete lots and split before transfer using the mark, not the start", () => {
  const { months, rows } = fixture(61);
  const cutoff = "2021-01-21";
  assert.deepEqual(sixtyMonthWindows(months.slice(0, 59), rows, cutoff), []);
  const windows = sixtyMonthWindows(months, rows, cutoff);
  assert.deepEqual(windows.map(({ from, mark, beforeTransfer }) => [from, mark, beforeTransfer]),
    [["2016-01-01", "2020-12-21", true], ["2016-02-01", cutoff, false]]);
});

test("uses one fixed path per funding schedule and separates rolling from nonoverlapping five-year windows", () => {
  const { months, rows } = fixture(61);
  const seen = [];
  const buildLags = (deposits) => {
    seen.push(deposits.length);
    return { checkpoint: deposits.map(() => 0), priceDirect: deposits.map(() => 1) };
  };
  const result = auditSixtyMonthStudy({ months, rows, before: "2021-01-21", budgetCents: 1000,
    protocol: { reservePercent: 50, purchaseFeeBps: 0, minRelativeEdgePercent: 0.5 }, buildLags });
  assert.deepEqual(seen, [61, 61, 61]);
  assert.equal(result.rolling.windows, 2);
  assert.equal(result.beforeTransfer.windows, 1);
  assert.equal(result.disjoint.windows, 1);
  const [first] = result.disjointWindows;
  assert.equal(first.paydays[28][0].fixed.priceDirect.waitMonths, 60);
  assert.ok(first.paydays[28][0].fixed.priceDirect.worstPercent < 0);
  for (const { matched, oracle, fixed } of result.rolling.bySpan) {
    assert.equal(matched, 2);
    assert.deepEqual(oracle, { tenWaits: 0, allMonths: 0 });
    assert.equal(fixed.checkpoint.bestWeakestPaydayPercent, 0);
    assert.equal(fixed.priceDirect.beatsEarliestOnAllPaydays, 0);
  }
});
