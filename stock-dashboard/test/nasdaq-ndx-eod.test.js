const assert = require("node:assert/strict");
const test = require("node:test");
const { fetchNasdaqNdxEod, readNasdaqNdxEod, SOURCE } = require("../lib/nasdaq-ndx-eod");

const date = "2030-05-17";
const tradeDate = date + "T00:00:00";
const row = { TimeStamp: tradeDate, TradeDate: tradeDate, Currency: "USD", Value: 145.126034, Close: null };
const data = { iTotalRecords: 1, iTotalDisplayRecords: 1, aaData: [row] };
const bytes = (object) => Buffer.from(JSON.stringify(object));

test("the public request uses only NDX EOD and the exact date, without credentials or redirects", async () => {
  const result = await fetchNasdaqNdxEod(date, async (url, options) => {
    assert.equal(url, SOURCE);
    assert.equal(options.method, "POST");
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.deepEqual(Object.fromEntries(options.body), { id: "NDX", startDate: tradeDate, endDate: tradeDate, timeOfDay: "EOD" });
    return new Response(bytes(data));
  });
  assert.deepEqual(result.bytes, bytes(data));
  assert.deepEqual(result.close, { date, adjustedClose: 145.13 });
  await assert.rejects(() => fetchNasdaqNdxEod(date, async () => new Response(Buffer.alloc(65537))), /size limit/);
});

test("only a single dated dollar index value is accepted, not a wrong date, an intraday row or another field", () => {
  for (const aaData of [[], [row, row], [{ ...row, TradeDate: "2030-05-16T00:00:00" }],
    [{ ...row, TimeStamp: date + "T14:00:00" }], [{ ...row, Currency: "EUR" }], [{ ...row, Value: null, Close: 123 }]]) {
    assert.throws(() => readNasdaqNdxEod(bytes({ ...data, aaData }), date), /does not verify/);
  }
});
