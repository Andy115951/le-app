import { parseVxnCsv } from "./vxn-trend.mjs";
import volatility from "./top-up-relative-volatility.js";
import study from "./drawdown-vxn-study.js";
import { previewFiveDaySourceFiles } from "./top-up-five-day-collection.mjs";

const SERIES = [["VXNCLS", "vxn", parseVxnCsv], ["VIXCLS", "vix", volatility.parseVixCsv]];
const ENDPOINT = "https://fred.stlouisfed.org/graph/fredgraph.csv";
const DAY = 86_400_000, MAX_BYTES = 512 * 1024;
const decode = (bytes) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

async function probeSeries({ from, through, series, parse, fetcher }) {
  const result = (status, fields = {}) => ({ status, ...fields });
  const url = new URL(ENDPOINT);
  url.search = new URLSearchParams({ id: series, cosd: from, coed: through }).toString();
  let response;
  try {
    response = await fetcher(url, { redirect: "error", credentials: "omit",
      headers: { Accept: "text/csv" }, signal: AbortSignal.timeout(12_000) });
  } catch {
    return result("transport_unavailable");
  }
  if (!response.ok || !response.body) return result("unexpected_http_response", { httpStatus: response.status });
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > MAX_BYTES) break;
      chunks.push(chunk);
    }
  } catch {
    if (size <= MAX_BYTES) return result("response_interrupted");
  }
  if (size > MAX_BYTES) return result("response_too_large");
  try {
    const bytes = Buffer.concat(chunks), csv = decode(bytes);
    const header = csv.split(/\r?\n/, 1)[0];
    if (header !== "observation_date," + series && header !== "DATE," + series) return result("unexpected_series_header");
    const rows = parse(csv);
    if (rows.some(({ date }) => date < from || date > through)) return result("out_of_range_session");
    return result("csv_checked", { bytes, latestDay: rows.at(-1)?.date ?? null });
  } catch {
    return result("invalid_csv");
  }
}

export async function probeFiveDayFredPair({ readiness, window, fetcher = fetch }) {
  const through = window.expectedBufferedDay;
  const captureContext = {
    windowStatus: window.status,
    archivedChannelCutoffLocal: window.archivedChannelCutoffLocal ?? null,
    channelCutoffStatus: window.archivedChannelCutoffLocal ? "archived_fund_receipt" : "not_verified_in_fund_archive",
    retentionRightsStatus: "not_checked_by_probe",
    recordsCutoffEvidence: false
  };
  if (!study.isDate(through) || window.status === "calendar_unverified" || window.status === "exchange_not_eligible" ||
      window.status === "archived_channel_closed") {
    return { ...window, scope: "public_fred_files_probe_not_archival_evidence", status: "no_verified_buffered_session_to_probe", captureContext };
  }
  const from = new Date(Date.parse(through) - 850 * DAY).toISOString().slice(0, 10);
  const checked = await Promise.all(SERIES.map(([series, key, parse]) =>
    probeSeries({ from, through, series, parse, fetcher }).then((payload) => ({ series, key, ...payload }))));
  const feeds = Object.fromEntries(checked.map(({ series, key, bytes, ...fields }) => [series, fields]));
  const source = checked.every(({ bytes }) => bytes) ?
    previewFiveDaySourceFiles({ ...readiness, candidate: Object.fromEntries(checked.map(({ key, bytes }) => [key, bytes])) }) :
    { date: window.date, asOf: readiness.asOf, expectedBufferedDay: through, status: "fred_inputs_unavailable" };
  return { ...source, scope: "public_fred_files_probe_not_archival_evidence", requestedFrom: from, requestedThrough: through,
    captureContext, feeds, authorizesChange: false };
}
