const assert = require("node:assert/strict");
const test = require("node:test");
const { pairedHoldoutCalendar } = require("../lib/top-up-five-day-transfer");

test("fund transfer requires a shared opening anchor and terminal mark and removes unpaired pricing dates", () => {
  const dates = ["2030-01-02", "2030-01-03", "2030-01-04", "2030-01-07", "2030-01-08"];
  const market = dates.map((date, i) => ({ date, adjustedClose: 20 + i }));
  const nav = Object.fromEntries(["cathay", "southern"].map((key, i) => [key,
    dates.filter((_, j) => j !== 2 + i).map((date, j) => ({ date, nav: 1 + j + 10 * i }))]));
  const result = pairedHoldoutCalendar(market, nav, dates[1], dates[4]);
  assert.deepEqual(result.common.map(({ date }) => date), [dates[1], dates[4]]);
  for (const key of Object.keys(nav)) assert.deepEqual(result.nav[key], [nav[key][1], nav[key][3]]);
  assert.throws(() => pairedHoldoutCalendar(market, nav, "2030-01-01", dates[4]), /start anchor/);
  assert.throws(() => pairedHoldoutCalendar(market, nav, dates[1], dates[3]), /terminal date/);
});
