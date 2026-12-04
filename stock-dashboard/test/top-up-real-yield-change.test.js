const test = require("node:test");
const assert = require("node:assert/strict");
const { parseRealYieldCsv, withRealYieldChange } = require("../lib/top-up-real-yield-change");

test("DFII10 admits negative rates, skips known missing markers and rejects duplicate vintages", () => {
  assert.deepEqual(parseRealYieldCsv("observation_date,DFII10\n2020-01-01,.\n2020-01-02,-0.50\n2020-01-03,0.15"), [
    { date: "2020-01-02", value: -0.5 }, { date: "2020-01-03", value: 0.15 }
  ]);
  assert.throws(() => parseRealYieldCsv("DATE,DFII10\n2020-01-01,2\n2020-01-01,3"), /unordered/);
  assert.throws(() => parseRealYieldCsv("DATE,DGS10\n2020-01-01,2"), /DFII10/);
});

test("yield changes honor the 1/2 session publication envelope and reject stale coverage", () => {
  const market = Array.from({ length: 310 }, (_, i) => ({
    date: new Date(Date.UTC(2020, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100 + i
  }));
  const rates = market.map(({ date }, i) => ({ date, value: i + (i === 298 ? 100 : 0) }));
  const order = { date: market[300].date, priorCloseDate: market[299].date };
  const one = withRealYieldChange(market, rates, 1)(order);
  assert.equal(one[4], 105);
  assert.equal(withRealYieldChange(market, rates, 2)(order)[4], 5);
  const revised = rates.map((row, i) => i >= 299 ? { ...row, value: -999 } : row);
  assert.deepEqual(withRealYieldChange(market, revised, 1)(order), one);
  assert.throws(() => withRealYieldChange(market, rates.slice(0, 270), 1)(order), /recent matched coverage/);
  assert.throws(() => withRealYieldChange(market, rates, 0), /conservative/);
});
