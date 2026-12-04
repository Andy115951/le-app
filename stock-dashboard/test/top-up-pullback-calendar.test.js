const test = require("node:test");
const assert = require("node:assert/strict");
const { auditPullbackCalendar } = require("../lib/top-up-pullback-calendar");

function fixture(closed = [], headroom = Infinity) {
  const from = "2030-01-01", through = "2030-06-30";
  const asOf = Date.parse(from);
  const market = Array.from({ length: 481 }, (_, i) => ({
    date: new Date(asOf + (i - 300) * 86400000).toISOString().slice(0, 10),
    adjustedClose: i % 16 < 8 ? 100 : 88
  }));
  const rows = market.filter(({ date }) => date >= from && !closed.includes(date))
    .map(({ date, adjustedClose: nav }) => ({ date, nav, minOrderCents: 100, headroom }));
  return { market, rows, from, through };
}

test("change only actual funding on the native grid before switching the remaining grid", () => {
  const input = fixture(["2030-02-01", "2030-02-02", "2030-04-18"]);
  const result = auditPullbackCalendar(input).recentBlock.paydays[1];
  assert.equal(result.mark, input.through);
  assert.equal(result.principalCents, result.months * 4000);
  assert.deepEqual(result.changedMonthPairs, [{ nominal: "2030-02-01", native: "2030-02-01", fund: "2030-02-03" }]);
  for (const p of Object.values(result.policies)) {
    assert.ok(Math.abs(p.combinedCalendarPoints - (p.versusEarliestPercent.fundArrivalFundGrid -
      p.versusEarliestPercent.nativeUsd)) < 1e-10);
    assert.equal(p.worstFundArrivalShiftPercent, Math.min(p.versusEarliestPercent.fundOnTime,
      p.versusEarliestPercent.fundEarlierCash, p.versusEarliestPercent.fundLaterCash));
  }
});

test("calendar contributions are exactly zero on identical calendars and availability", () => {
  const block = auditPullbackCalendar(fixture()).recentBlock;
  for (const lane of Object.values(block.paydays)) {
    assert.equal(lane.changedArrivalDates, 0);
    for (const p of Object.values(lane.policies)) {
      assert.equal(p.combinedCalendarPoints, 0);
      assert.equal(p.versusEarliestPercent.fundOnTime, p.versusEarliestPercent.nativeUsd);
    }
  }
});

test("actual fund stress is not graded with incomplete capital or an invalid modeled calendar", () => {
  const input = fixture([], 0);
  const p = auditPullbackCalendar(input).recentBlock.paydays[1].policies["10"];
  assert.equal(p.versusEarliestPercent.fundOnTime, null);
  assert.equal(p.allFundShiftsPositive, null);
  const invalid = input.rows.concat({ date: "2030-07-04", nav: 50, minOrderCents: 100, headroom: 100 });
  assert.throws(() => auditPullbackCalendar({ ...input, rows: invalid }), /modeled capacity/);
});
