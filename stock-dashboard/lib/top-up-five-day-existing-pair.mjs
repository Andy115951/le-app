import { readdirSync } from "node:fs";
import { join } from "node:path";
import { inspectPairedVolatility } from "./vxn-paired-evidence.mjs";
import { rankCapturedVxn } from "./vxn-local-rank.mjs";
import { parseVxnCsv } from "./vxn-trend.mjs";
import volatility from "./top-up-relative-volatility.js";
import drafts from "./qdii-southern-open-draft.js";

const PAIR_NAME = /^([a-f0-9]{64})\.paired-volatility\.json$/;
const decode = (bytes) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const CSV_LIMIT = 512 * 1024;

export function checkExistingFiveDayPair({ directory, date, expectedDate, cutoffLocal, protocol, calendar, marketInput, asOf }) {
  let files;
  try { files = readdirSync(directory); } catch (error) { if (error.code !== "ENOENT") throw error; return null; }
  const expectedIndex = marketInput.market.findIndex((row) => row.date === expectedDate);
  const buffer = expectedIndex >= 1 ? marketInput.market[expectedIndex - 1].date : null;
  if (!buffer) return null;
  const cutoff = new Date(date + "T" + cutoffLocal + ":00+08:00").toISOString();
  const comparable = files.flatMap((name) => {
    const id = PAIR_NAME.exec(name)?.[1];
    if (!id) return [];
    const entry = JSON.parse(decode(drafts.readPinned(directory, id, "paired-volatility.json", 4096).bytes));
    if (entry.date !== date || entry.capturedAt >= cutoff || entry.expectedVxnObservationDay !== expectedDate) return [];
    return [inspectPairedVolatility({ directory, id, asOf, protocol, calendar })];
  }).sort((a, b) => a.capturedAt.localeCompare(b.capturedAt) || a.id.localeCompare(b.id));
  const inputs = join(directory, "inputs");
  for (const { id, capturedAt, vxnSha256, vixSha256 } of comparable) {
    const load = (sha, suffix) => decode(drafts.readPinned(inputs, sha, suffix, CSV_LIMIT).bytes);
    const vix = new Set(volatility.parseVixCsv(load(vixSha256, "vix.csv")).map((row) => row.date));
    const buffered = parseVxnCsv(load(vxnSha256, "vxn.csv")).filter((row) => row.date < expectedDate && vix.has(row.date));
    // Frozen selection chooses the earliest buffered session match before testing its coverage.
    if (buffered.at(-1)?.date !== buffer) continue;
    const { status, observations, lagSessions } = rankCapturedVxn({ ...marketInput, observations: buffered, expectedDate });
    return { eligible: status === "ranked_from_cutoff_snapshot" && lagSessions === 1,
      capture: { id, capturedAt, date, vxnSha256, vixSha256 }, observedOn: buffer,
      rankStatus: status, pairedLookbackObservations: observations ?? null };
  }
  return null;
}
