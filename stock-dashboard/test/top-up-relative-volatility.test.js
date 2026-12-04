const test = require("node:test");
const assert = require("node:assert/strict");
const { parseVixCsv, relativeVolatilityRanks, compareRelativeVolatility } = require("../lib/top-up-relative-volatility");

test("the VIX parser accepts its own FRED schema, not VXN or invented close dates", () => {
  assert.deepEqual(parseVixCsv("\uFEFFobservation_date,VIXCLS\r\n2030-01-02,.\r\n2030-01-03,20.5"),
    [{ date: "2030-01-03", value: 20.5 }]);
  assert.throws(() => parseVixCsv("DATE,VXNCLS\n2030-01-02,20"), /Expected FRED VIXCLS/);
  assert.throws(() => parseVixCsv("DATE,VIXCLS\n2030-02-30,20"), /dates must be valid/);
});

test("relative and raw ranks use the same observed Nasdaq dates and never carry forward the denominator", () => {
  const market = Array.from({ length: 540 }, (_, i) => ({
    date: new Date(Date.UTC(2030, 0, 1) + i * 86_400_000).toISOString().slice(0, 10)
  }));
  const vxn = market.map(({ date }, i) => ({ date, value: i >= 538 ? 40 : 20 }));
  const vix = market.map(({ date }, i) => ({ date, value: i >= 538 ? 40 : 10 }));
  vix.pop();
  const rows = [{ date: market[539].date, priorCloseDate: market[538].date }];
  const ranks = relativeVolatilityRanks(rows, market, vxn, vix, market[539].date);
  assert.deepEqual(ranks.raw.get(rows[0].date), [0, 100]);
  assert.deepEqual(ranks.relative.get(rows[0].date), [0, 0]);
  const gap = relativeVolatilityRanks(rows, market, vxn, vix.slice(0, -1), market[539].date);
  assert.deepEqual(gap.raw.get(rows[0].date), [0, null]);
  assert.deepEqual(gap.relative.get(rows[0].date), [0, null]);
});

test("the quarterly neutral selects the same expected number of waits without using payoff for the policy", () => {
  const dates = ["2030-01-02", "2030-02-04", "2030-04-03", "2030-05-04", "2030-05-05"];
  const map = (values) => new Map(dates.map((date, i) => [date, values[i]]));
  const raw = map([[99, 90], [10, 10], [99, 10], [99, 80], [99, null]]);
  const relative = map([[10, 10], [99, 10], [99, 10], [99, 10], [99, 99]]);
  const samples = dates.map((date, i) => ({ date, y: [0, [2, -2, 4, 0, 100][i]] }));
  const r = compareRelativeVolatility(samples, { raw, relative });
  assert.equal(r.priceableLots, 5);
  assert.equal(r.pairedLots, 4);
  assert.equal(r.alwaysWaitOneEdgePercent, 1);
  assert.equal(r.conservativeLag1.raw.waits, 3);
  assert.equal(r.conservativeLag1.raw.quarterMatchedExpectedPercent, 1);
  assert.equal(r.conservativeLag1.raw.edgeVsQuarterMatchedPoints, 0.5);
  assert.equal(r.conservativeLag1.relative.edgeVsQuarterMatchedPoints, -0.5);
  assert.equal(r.conservativeLag1.relativeMinusRawPoints, -1);
  assert.equal(r.conservativeLag1.raw.worstOmitQuarterPoints, 0);
});
