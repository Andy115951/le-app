const { SOURCE } = require("./qdii-southern-preflight");

const MAX_STATUS_BYTES = 2 * 1024 * 1024;

async function downloadPublicStatus({ fetchStatus = fetch, maxBytes = MAX_STATUS_BYTES } = {}) {
  const response = await fetchStatus(SOURCE, { method: "POST", headers: { "Content-Type": "application/json" },
    body: "{}", redirect: "error", cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(15_000) });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    throw new Error("Southern public status response is unavailable or too large");
  }
  const reader = response.body.getReader();
  let size = 0;
  const parts = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error("Southern public status response is too large");
      }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts))); }
  catch { throw new Error("Southern public status did not return valid JSON"); }
}

module.exports = { downloadPublicStatus };
