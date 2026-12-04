const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpCashCarry, parseDgs3moCsv, buildCarryClock, breakEven } = require("../lib/top-up-cash-carry");

function fixture(growth) {
  const market = [], nav = [], rates = [];
  const start = Date.UTC(2028, 0, 1);
  for (let time = start; time < Date.UTC(2042, 0, 1); time += 86400000) {
    const date = new Date(time);
    const iso = date.toISOString().slice(0, 10);
    if ([0, 6].includes(date.getUTCDay())) continue;
    market.push({ date: iso, adjustedClose: 100 });
    nav.push({ date: iso, nav: 2 * (1 + growth / 100) ** ((time - start) / 86400000 / 365) });
    rates.push({ date: iso, annualPercent: 4 });
  }
  return { market, nav, rates, fromYear: 2030, testYear: 2035,
    confirmationYear: 2039, through: market.at(-1).date, cashCurrency: "USD" };
}

test("DGS3MO parser preserves zero and ignores only explicit blank or dot values", () => {
  const csv = "\uFEFFobservation_date,DGS3MO\r\n2030-01-01,.\r\n2030-01-02,0\r\n2030-01-03,4.2\r\n";
  assert.deepEqual(parseDgs3moCsv(csv), [{ date: "2030-01-02", annualPercent: 0 },
    { date: "2030-01-03", annualPercent: 4.2 }]);
  assert.throws(() => parseDgs3moCsv("observation_date,DGS3MO\n2030-01-01,NA"), /Malformed/);
  assert.throws(() => parseDgs3moCsv("observation_date,DGS3MO\n2030-01-02,1\n2030-01-01,."), /Malformed/);
});

test("cash proxy counts calendar days, lags the observation, and does not cross long gaps", () => {
  const rates = [{ date: "2030-01-01", annualPercent: 4 }, { date: "2030-01-04", annualPercent: 8 }];
  const carry = buildCarryClock(rates, "2030-01-03", "2030-01-08");
  const expected = 1.04 ** (3 / 365) * 1.08 ** (2 / 365) - 1;
  assert.ok(Math.abs(carry("2030-01-03", "2030-01-08") - expected) < 1e-12);
  assert.equal(carry("2030-01-05", "2030-01-05"), 0);
  assert.throws(() => carry("2030-01-07", "2030-01-05"), /coverage/);
  assert.throws(() => buildCarryClock(rates, "2030-01-03", "2030-01-20"), /cover the modeled cash dates/);
});

test("equal constant Nasdaq growth and net cash carry are economically identical at release", () => {
  const input = fixture(4);
  const { horizons } = buildTopUpCashCarry({ ...input, cashRates: input.rates, purchaseFeeBps: 12 });
  for (const { disjoint } of horizons) {
    const review = disjoint.review15And20;
    assert.ok(review.windows > 0);
    assert.ok(review.flatYieldDeltaBps[0] < 0);
    assert.equal(Math.abs(review.flatYieldDeltaBps[4]), 0);
    assert.equal(Math.abs(review.meanProxyDeltaBps), 0);
    assert.ok(review.flatYieldDeltaBps[6] > 0);
    assert.equal(review.breakEvenOnMeanDelta.annualPercent, 4);
  }
});

test("break-even separates already ahead, a root, and an out-of-range result", () => {
  assert.equal(breakEven((rate) => rate).status, "alreadyBreaksEven");
  assert.equal(breakEven((rate) => rate - 3.25).annualPercent, 3.25);
  assert.deepEqual(breakEven((rate) => rate - 101), { status: "above100", annualPercent: null });
});

test("USD rates cannot be applied to RMB funds or stacked with existing cash interest", () => {
  const input = fixture(4);
  assert.throws(() => buildTopUpCashCarry({ ...input, cashCurrency: "CNY", cashRates: input.rates }), /only supports USD/);
  assert.throws(() => buildTopUpCashCarry({ ...input, cashAnnualYieldPercent: 1 }), /separately applied cash yield/);
  assert.equal(buildTopUpCashCarry({ ...input, cashCurrency: "CNY" }).horizons[0].disjoint.review15And20.meanProxyDeltaBps, null);
});
