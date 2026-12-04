const { SOURCE, buildSzseOnshoreArchive, inspectSzseOnshoreArchive } = require("./szse-onshore-cutoff-receipt");

const MAX_BYTES = 256 * 1024, MAX_REQUEST_MS = 12_000, MIN_REQUEST_MS = 1_000;
const STARTABLE = new Set(["need_quote_and_fund_receipt", "need_onshore_quote"]);

function planCapture(collection, asOf) {
  const now = Date.parse(asOf), { state, date, nextCandidate, today } = collection;
  if (!Number.isFinite(now) || new Date(now).toISOString() !== asOf || asOf < collection.asOf) throw new Error("Invalid capture clock");
  const cutoff = Date.parse(nextCandidate?.latestQuoteAt);
  const active = nextCandidate?.date === date && asOf >= nextCandidate.opensAt && asOf < nextCandidate.latestQuoteAt;
  const alreadyCaptured = today.eligibleQuotes > 0;
  const timeoutMs = active ? Math.min(MAX_REQUEST_MS, cutoff - now - 1) : 0;
  const canFetch = state && STARTABLE.has(state) && active && !alreadyCaptured && timeoutMs >= MIN_REQUEST_MS;
  return { status: canFetch ? "ready_for_one_public_request" : alreadyCaptured ? "eligible_quote_already_retained" :
    STARTABLE.has(state) && active ? "insufficient_time_before_cutoff" : state === "before_sampling_window" && nextCandidate?.date === date &&
      asOf >= nextCandidate.opensAt ? "refresh_local_collection_state" : state,
    asOf, date, nextCandidate, knownFundCutoff: today.knownFundCutoff ?? null, timelyFundReceiptPresent: today.fundReceipt === "timely",
    canFetch: !!canFetch, effectiveCutoffAt: active ? nextCandidate.latestQuoteAt : null,
    requestTimeoutMs: canFetch ? timeoutMs : null, createsFundReceipt: false };
}

async function captureOneQuote({ collection, diagnostic = false, clock = () => new Date().toISOString(), fetcher = fetch }) {
  const requestStartedAt = clock(), plan = diagnostic ? null : planCapture(collection, requestStartedAt);
  if (!diagnostic && !plan.canFetch) return { status: "request_not_sent", plan, artifact: null };
  const response = await fetcher(SOURCE, { signal: AbortSignal.timeout(plan?.requestTimeoutMs ?? MAX_REQUEST_MS),
    redirect: "error", credentials: "omit", headers: { accept: "application/json", "cache-control": "no-cache" } });
  if (!response.ok || !response.body) throw new Error(`SZSE request returned HTTP ${response.status}`);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_BYTES) throw new Error("SZSE response exceeded the local capture byte limit");
    chunks.push(Buffer.from(chunk));
  }
  const receivedAt = clock(), body = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  const archive = buildSzseOnshoreArchive({ requestStartedAt, receivedAt, body });
  const receipt = inspectSzseOnshoreArchive(archive);
  const eligible = !diagnostic && receipt.status === "within_research_window" && receivedAt < plan.effectiveCutoffAt;
  return { status: eligible ? "quote_only_pending_independent_fund_pairing" : "diagnostic_only", plan, receipt,
    artifact: { folder: eligible ? "within_research_window" : "diagnostics", archive }, createsFundReceipt: false };
}

module.exports = { planCapture, captureOneQuote };
