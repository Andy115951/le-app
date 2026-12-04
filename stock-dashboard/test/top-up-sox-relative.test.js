const test = require("node:test");
const assert = require("node:assert/strict");
const { parseFredSoxCsv, withSoxRelativeStrength } = require("../lib/top-up-sox-relative");
const { priorCloseFeatures } = require("../lib/top-up-entry-payoff");

test("the local SOX import checks the series and does not synthesize missing closes", () => {
  assert.deepEqual(parseFredSoxCsv("observation_date,NASDAQSOX\n2024-01-01,.\n2024-01-02,2400\n"),
    [{ date: "2024-01-02", adjustedClose: 2400 }]);
  assert.throws(() => parseFredSoxCsv("observation_date,NASDAQ100\n2024-01-02,100"), /NASDAQSOX/);
});

test("SOX relative strength compares the same five sessions without using same-date or later closes", () => {
  const market = Array.from({ length: 270 }, (_, i) => ({
    date: new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100 + i
  }));
  const sox = market.map(({ date }, i) => ({ date, adjustedClose: i > 260 ? 1e8 : 200 + i * i }));
  const row = { date: market[261].date, priorCloseDate: market[260].date };
  const base = priorCloseFeatures(market)(row);
  for (const lag of [0, 1]) {
    const actual = withSoxRelativeStrength(market, sox, lag)(row);
    assert.deepEqual(actual.slice(0, 4), base);
    const logReturn = (prices) => Math.log(prices[260 - lag].adjustedClose / prices[255 - lag].adjustedClose);
    assert.ok(Math.abs(actual[4] - (logReturn(sox) - logReturn(market)) * 100) < 1e-10);
    const missing = sox.filter(({ date }) => date !== market[255 - lag].date);
    assert.throws(() => withSoxRelativeStrength(market, missing, lag)(row), /dated pre-cutoff/);
  }
  assert.throws(() => withSoxRelativeStrength(market, sox)({ ...row, priorCloseDate: row.date }), /strictly prior/);
});
