const assert = require("node:assert/strict");
const test = require("node:test");
const { downloadPublicStatus } = require("../lib/qdii-southern-status-probe");
const { SOURCE } = require("../lib/qdii-southern-preflight");

test("probe calls only the issuer public status URL without credentials, parameters or redirects", async () => {
  const snapshot = { code: "synthetic", data: {} };
  const result = await downloadPublicStatus({ fetchStatus: async (url, options) => {
    assert.equal(url, SOURCE);
    assert.equal(options.method, "POST");
    assert.equal(options.body, "{}");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.equal(options.credentials, "omit");
    assert.deepEqual(Object.keys(options.headers), ["Content-Type"]);
    assert.ok(options.signal instanceof AbortSignal);
    return new Response(JSON.stringify(snapshot));
  } });
  assert.deepEqual(result, snapshot);
});

test("probe rejects transport errors and non-JSON or malformed UTF-8 responses", async () => {
  for (const payload of ["<html>error</html>", Uint8Array.from([0xc3, 0x28])]) {
    await assert.rejects(downloadPublicStatus({ fetchStatus: async () => new Response(payload) }), /valid JSON/);
  }
  await assert.rejects(downloadPublicStatus({ fetchStatus: async () => new Response("", { status: 503 }) }), /unavailable/);
});

test("probe enforces both the declared length and the actual streaming byte count", async () => {
  let cancelled = false;
  const oversized = new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(6)); }, cancel() { cancelled = true; }
  }));
  await assert.rejects(downloadPublicStatus({ maxBytes: 8, fetchStatus: async () => oversized }), /too large/);
  assert.equal(cancelled, true);
  await assert.rejects(downloadPublicStatus({ maxBytes: 8,
    fetchStatus: async () => new Response("{}", { headers: { "content-length": "9" } }) }), /too large/);
});
