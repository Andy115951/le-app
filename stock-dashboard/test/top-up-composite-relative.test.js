const test = require("node:test");
const assert = require("node:assert/strict");
const { parseFredCompositeCsv, withCompositeRelativeStrength } = require("../lib/top-up-composite-relative");

const market = Array.from({ length: 255 }, (_, i) => ({
  date: new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 1.01 ** i
}));
const composite = market.map(({ date }, i) => ({ date, adjustedClose: 1.005 ** i }));
const asOf = { date: market[253].date, priorCloseDate: market[252].date };

test("relative strength uses the same dated endpoints and never reads the receipt-day close", () => {
  const feature = withCompositeRelativeStrength(market, composite);
  const value = feature(asOf);
  const expected = 2000 * (Math.log(1.01) - Math.log(1.005));
  assert.ok(Math.abs(value.at(-1) - expected) < 1e-10);
  const contaminated = composite.map((row, i) => i < 253 ? row : { ...row, adjustedClose: 1000 });
  assert.deepEqual(withCompositeRelativeStrength(market, contaminated)(asOf), value);
  assert.throws(() => feature({ ...asOf, priorCloseDate: asOf.date }), /strictly prior/);
});

test("missing Composite endpoints fail instead of shifting training dates or mixing windows", () => {
  for (const missing of [232, 252]) {
    const feature = withCompositeRelativeStrength(market, composite.filter((_, i) => i !== missing));
    assert.throws(() => feature(asOf), /exact matched closes/);
  }
});

test("the Composite importer rejects the similar NASDAQ100 series and invalid closes", () => {
  assert.deepEqual(parseFredCompositeCsv("DATE,NASDAQCOM\n2024-01-01,.\n2024-01-02,101\n"),
    [{ date: "2024-01-02", adjustedClose: 101 }]);
  assert.throws(() => parseFredCompositeCsv("observation_date,NASDAQ100\n2024-01-02,101\n"), /NASDAQCOM CSV/);
  assert.throws(() => parseFredCompositeCsv("observation_date,NASDAQCOM\n2024-01-02,-1\n"), /positive FRED/);
});
