const test = require("node:test");
const assert = require("node:assert/strict");
const { auditFundNavTransfer, pairedFundCalendars } = require("../lib/top-up-fund-nav-transfer");

test("the paired calendar cannot use a date supplied by only one fund or after the cutoff", () => {
  const reference = [1, 2, 3, 5].map((day) => ({ date: `2030-01-0${day}`, nav: day }));
  const other = [2, 3, 4, 5].map((day) => ({ date: `2030-01-0${day}`, nav: day * 2 }));
  const result = pairedFundCalendars({ reference, other, from: "2030-01-01", through: "2030-01-04" });
  assert.deepEqual(result.calendar, ["2030-01-02", "2030-01-03"]);
  assert.deepEqual(result.unmatchedDates, [1, 1]);
  assert.equal(result.rows[0][0].headroom, Infinity);
  assert.equal(result.rows[1][0].nav, 4);
  assert.throws(() => pairedFundCalendars({ reference: reference.toReversed(), other, from: "2030-01-01", through: "2030-01-04" }),
    /unique and sorted/);
});

test("price scale cannot change paired historical strategy returns or manufacture extra years", () => {
  const start = Date.parse("2018-01-01");
  const market = Array.from({ length: 770 }, (_, i) => ({
    date: new Date(start + i * 86400000).toISOString().slice(0, 10), adjustedClose: 100 - i % 19
  }));
  const from = "2019-01-01", through = market.at(-1).date;
  const reference = market.filter(({ date }) => date >= from).map(({ date, adjustedClose }) =>
    ({ date, nav: adjustedClose / 100 }));
  const other = reference.map(({ date, nav }) => ({ date, nav: nav * 2 }));
  const result = auditFundNavTransfer({ market, reference, other, from, through });
  assert.deepEqual(result.completeFundingYears, [2019]);
  assert.deepEqual(result.bands, []);
  for (const score of Object.values(result.strategies)) {
    assert.ok(Math.abs(score.reference.meanTerminalEdgePercent - score.other.meanTerminalEdgePercent) < 1e-9);
    assert.equal(score.yearsEitherSignChanged, 0);
  }
});
