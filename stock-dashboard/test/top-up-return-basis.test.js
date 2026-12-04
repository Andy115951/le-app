const assert = require("node:assert/strict");
const test = require("node:test");
const { alignMarketCalendar, buildTopUpReturnBasis, omitKnownMismatches, parseReturnBasisCsv } = require("../lib/top-up-return-basis");

const row = (date, adjustedClose = 100) => ({ date, adjustedClose });

function fixture() {
  const market = [];
  for (let time = Date.UTC(2028, 0, 1); time < Date.UTC(2042, 0, 1); time += 86400000) {
    const d = new Date(time);
    if (![0, 6].includes(d.getUTCDay())) market.push(row(d.toISOString().slice(0, 10), 80 + market.length / 30));
  }
  const gross = market.map(({ date, adjustedClose }) => row(date, adjustedClose * 4));
  const notionalNet = market.map(({ date, adjustedClose }) => row(date, adjustedClose * 2));
  return { market, gross, notionalNet,
    config: { fromYear: 2030, testYear: 2035, confirmationYear: 2039, through: market.at(-1).date } };
}

test("FRED valuation parsers require exact separate series headers and keep blank closes absent", () => {
  assert.deepEqual(parseReturnBasisCsv("observation_date,NASDAQXNDX\r\n2030-01-01,.\r\n2030-01-02,104", "gross"),
    [row("2030-01-02", 104)]);
  assert.throws(() => parseReturnBasisCsv("DATE,NASDAQXNDXNNR\n2030-01-02,104", "gross"), /Expected the FRED NASDAQXNDX CSV/);
  assert.throws(() => parseReturnBasisCsv("DATE,NASDAQXNDX\n2030-01-02,0", "gross"), /Invalid positive/);
});

test("historical discrepancies must be reviewed explicitly and are removed from both bases", () => {
  const a = [row("2029-12-31"), row("2030-01-01"), row("2030-01-02"), row("2030-01-04")];
  const b = [row("2029-12-31"), row("2030-01-02"), row("2030-01-03"), row("2030-01-04")];
  const series = { price: a, gross: b };
  assert.throws(() => alignMarketCalendar(a, b, 2030, "2030-01-04"), /identical sessions/);
  assert.throws(() => omitKnownMismatches(series, ["2030-01-01"], 2030, "2030-01-04"), /2030-01-03/);
  assert.throws(() => omitKnownMismatches(series, ["2030-01-01", "2030-01-02", "2030-01-03"], 2030, "2030-01-04"),
    /Historical sessions disagree/);
  const paired = omitKnownMismatches(series, ["2030-01-01", "2030-01-03"], 2030, "2030-01-04");
  assert.deepEqual(paired.price, paired.gross);
  assert.deepEqual(alignMarketCalendar(paired.price, paired.gross, 2030, "2030-01-04").map(({ date }) => date),
    ["2029-12-31", "2030-01-02", "2030-01-04"]);
});

test("points on a different base scale yield the same strategy ranking and matched cohorts", () => {
  const input = fixture();
  const result = buildTopUpReturnBasis(input);
  assert.deepEqual(result.bases, ["price", "gross", "notionalNet"]);
  for (const horizon of result.horizons) {
    assert.ok(horizon.disjoint.windows > 0);
    for (const compare of Object.values(horizon.rolling.policies)) {
      assert.equal(compare.meanChangeFromPriceBps.gross, 0);
      assert.equal(compare.meanChangeFromPriceBps.notionalNet, 0);
      assert.equal(compare.signChangesVsPriceWindows.gross, 0);
    }
  }
  assert.throws(() => buildTopUpReturnBasis({ ...input, config: { ...input.config, waitSessions: 30 } }), /fixes January/);
});

test("even an explicitly flagged missing terminal quote cannot be extrapolated", () => {
  const input = fixture();
  input.gross = input.gross.slice(0, -1);
  assert.throws(() => buildTopUpReturnBasis({ ...input,
    config: { ...input.config, excludedSessionDates: [input.config.through] } }), /before the final close/);
});
