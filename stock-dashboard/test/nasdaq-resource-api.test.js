const assert = require("node:assert/strict");
const test = require("node:test");
const handler = require("../api/nasdaq/[resource]");

function responseRecorder() {
  return {
    headers: {},
    statusCode: null,
    body: null,
    setHeader(name, value) { this.headers[name] = value; },
    end(value) { this.body = JSON.parse(value); }
  };
}

test("earnings resource rejects an invalid status before requiring server configuration", async function () {
  const res = responseRecorder();
  await handler({ method: "GET", query: { resource: "earnings", start: "2026-08-01", end: "2026-08-31", status: "invented" } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.deepEqual(res.body, { ok: false, error: "Invalid earnings status; expected scheduled, reported, or cancelled" });
});

test("Nasdaq resource remains read-only", async function () {
  const res = responseRecorder();
  await handler({ method: "POST", query: { resource: "earnings" } }, res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.Allow, "GET");
});

test("only a public NDX prices response adds uncached close-reference metadata", async function (t) {
  const keys = { SUPABASE_URL: process.env.SUPABASE_URL, SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY };
  process.env.SUPABASE_URL = "https://example.test";
  process.env.SUPABASE_SECRET_KEY = "fictional-test-key";
  t.after(() => {
    for (const [key, value] of Object.entries(keys)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const mocked = t.mock.method(global, "fetch", async (value) => {
    const url = new URL(value);
    assert.ok(["/rest/v1/instruments", "/rest/v1/price_bars_daily"].includes(url.pathname));
    const rows = url.pathname.endsWith("/instruments")
      ? [{ id: 1, symbol: url.searchParams.get("symbol").slice(3) }]
      : [{ market_date: "2026-11-25", close: 100 }];
    return { ok: true, text: async () => JSON.stringify(rows) };
  });
  for (const symbol of ["NDX", "QQQ"]) {
    const res = responseRecorder();
    const req = { method: "GET", query: { resource: "prices", symbol } };
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(Object.hasOwn(res.body, "closeReference"), symbol === "NDX");
    assert.equal(res.headers["Cache-Control"] === "no-store", symbol === "NDX");
    assert.deepEqual(res.body.prices, [{ market_date: "2026-11-25", close: 100 }]);
  }
  assert.equal(mocked.mock.callCount(), 4);
});
