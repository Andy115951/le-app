const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpFxAttribution, parseDexchusCsv, valueInCny } = require("../lib/top-up-fx-attribution");

function fixture() {
  const market = [];
  for (let time = Date.UTC(2028, 0, 1); time < Date.UTC(2042, 0, 1); time += 86400000) {
    const d = new Date(time);
    if (![0, 6].includes(d.getUTCDay())) market.push({ date: d.toISOString().slice(0, 10), adjustedClose: 100 });
  }
  const fund = market.filter(({ date }) => date !== "2030-01-07").map(({ date }) => ({ date, nav: 2 }));
  const rates = market.map(({ date }, i) => ({ date, cnyPerUsd: 5 + i / 1000 }));
  return { market, gross: market, rates, fund,
    config: { fromYear: 2030, testYear: 2035, confirmationYear: 2039, through: market.at(-1).date } };
}

test("CNY-per-USD quotes are multiplied, missing days use only past marks, and position buys do not read future FX", () => {
  const rates = parseDexchusCsv("observation_date,DEXCHUS\n2030-01-02,7\n2030-01-03,.\n2030-01-04,6\n");
  const utc = ["2030-01-02", "2030-01-03", "2030-01-04"].map((date) => ({ date, nav: 10 }));
  const result = valueInCny(utc, rates);
  assert.deepEqual(result.cny.map(({ nav }) => nav), [70, 70, 60]);
  assert.equal(result.carriedMarks, 1);
  assert.equal(result.oldestAge, 1);
  assert.throws(() => parseDexchusCsv("observation_date,USD\n2030-01-02,7"), /DEXCHUS/);
});

test("missing warmup and long rate gaps cannot be filled silently", () => {
  const rates = [{ date: "2030-01-02", cnyPerUsd: 6 }];
  assert.throws(() => valueInCny([{ date: "2030-01-01", nav: 100 }], rates), /Missing recent FX/);
  assert.throws(() => valueInCny([{ date: "2030-01-07", nav: 100 }], rates), /Missing recent FX/);
});

test("CNY carry and fund residual use identical settlement dates and sum to the observed difference", () => {
  const input = fixture();
  const result = buildTopUpFxAttribution(input);
  assert.equal(result.sharedMarks, input.market.filter(({ date }) => date >= "2030-01-01").length - 1);
  for (const h of result.horizons) {
    assert.ok(h.disjoint.windows > 0);
    const result = h.disjoint.policies.localDip3;
    assert.equal(result.meanTerminalDeltaBps.usd, 0);
    assert.equal(result.meanTerminalDeltaBps.fund, 0);
    assert.ok(result.meanTerminalDeltaBps.cny < 0);
    assert.ok(Math.abs(result.meanFxContributionBps + result.meanFundResidualBps) < 1e-4);
  }
});

test("the real fund must have a mark on the comparison end instead of using an unannounced earlier date", () => {
  const input = fixture();
  input.fund.pop();
  assert.throws(() => buildTopUpFxAttribution(input), /bracket the requested study/);
});
