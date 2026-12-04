import { closeSync, constants, fstatSync, openSync, readSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { buildVxnCapture } from "./vxn-local-evidence.mjs";
import { parseVxnCsv } from "./vxn-trend.mjs";
import { summarizeCapturedRanks } from "./vxn-local-rank.mjs";
import volatility from "./top-up-relative-volatility.js";
import sources from "./qdii-forward-sources.js";
import drafts from "./qdii-southern-open-draft.js";
import forward from "./top-up-forward.js";

const MAX = 512 * 1024;
const ENTRY = /^([a-f0-9]{64})\.paired-volatility\.json$/;
const text = (bytes) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const now = () => new Date().toISOString();
const localDay = (s) => new Date(Date.parse(s) + 8 * 3600000).toISOString().slice(0, 10);

function boundedCsv(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd), { size } = stat;
    if (!stat.isFile() || size < 1 || size > MAX) throw new Error("Use a regular CSV of at most 512 KB per series");
    const bytes = Buffer.alloc(size + 1);
    let used = 0;
    while (used < bytes.length) {
      const n = readSync(fd, bytes, used, bytes.length - used);
      if (!n) break;
      used += n;
    }
    if (used !== size) throw new Error("A volatility CSV changed size during capture");
    return bytes.subarray(0, size);
  } finally {
    closeSync(fd);
  }
}

function rebuild({ protocol, calendar, cutoffLocal, capturedAt, vxnBytes, vixBytes }) {
  const vxnSha256 = forward.digest(vxnBytes), vixSha256 = forward.digest(vixBytes);
  const vxnMeta = buildVxnCapture({ protocol, calendar, cutoffLocal, capturedAt,
    snapshotSha256: vxnSha256, bytes: vxnBytes, format: "fred" });
  const vix = volatility.parseVixCsv(text(vixBytes));
  const latestVix = vix.at(-1)?.date;
  if (!latestVix || latestVix > vxnMeta.expectedVxnObservationDay) throw new Error("VIX contains a later session or no valid close");
  const vixByDate = new Map(vix.map(({ date, value }) => [date, value]));
  const common = parseVxnCsv(text(vxnBytes)).flatMap(({ date, value }) =>
    vixByDate.has(date) ? [{ date, value, ratio: value / vixByDate.get(date) }] : []);
  return { entry: { version: 1, scope: "local_pair_not_source_release_time_or_strategy_score",
    protocolId: protocol.id, date: vxnMeta.date, capturedAt, cutoffLocal,
    expectedVxnObservationDay: vxnMeta.expectedVxnObservationDay, vxnSha256, vixSha256,
    latestVxn: vxnMeta.latestVxnObservationDay, latestVix, latestCommonDate: common.at(-1)?.date ?? null }, common };
}

export function capturePairedVolatility({ directory, vxnFile, vixFile, protocol, calendar, cutoffLocal, clock = now }) {
  const startedAt = clock(), vxnBytes = boundedCsv(vxnFile), vixBytes = boundedCsv(vixFile), capturedAt = clock();
  if (capturedAt < startedAt) throw new Error("Local clock moved backward during paired capture");
  const { entry } = rebuild({ protocol, calendar, cutoffLocal, capturedAt, vxnBytes, vixBytes });
  const inputs = join(directory, "inputs");
  sources.archivePublicBytes(inputs, vxnBytes, "vxn.csv");
  sources.archivePublicBytes(inputs, vixBytes, "vix.csv");
  const { sha256: id } = sources.archivePublicBytes(directory, Buffer.from(JSON.stringify(entry) + "\n"), "paired-volatility.json");
  return { id, ...entry };
}

function loadCapture({ directory, id, protocol, calendar, asOf }) {
  const entry = JSON.parse(text(drafts.readPinned(directory, id, "paired-volatility.json", 4096).bytes));
  if (!Number.isFinite(Date.parse(asOf)) || new Date(asOf).toISOString() !== asOf || entry.capturedAt > asOf) {
    throw new Error("Cannot replay a paired capture from after the inspection time");
  }
  const inputs = join(directory, "inputs");
  const vxnBytes = drafts.readPinned(inputs, entry.vxnSha256, "vxn.csv", MAX).bytes;
  const vixBytes = drafts.readPinned(inputs, entry.vixSha256, "vix.csv", MAX).bytes;
  const { entry: verified, common } = rebuild({ protocol, calendar, cutoffLocal: entry.cutoffLocal,
    capturedAt: entry.capturedAt, vxnBytes, vixBytes });
  if (JSON.stringify(entry) !== JSON.stringify(verified)) throw new Error("Paired capture does not reproduce its hash-bound metadata");
  return { entry: { id, ...verified }, common };
}

export const inspectPairedVolatility = (input) => loadCapture(input).entry;

export function summarizePairedVolatility({ directory, protocol, calendar, asOf, fundArchive, marketInput, captureHistory = [],
  includeConservative = false }) {
  if (!Number.isFinite(Date.parse(asOf)) || new Date(asOf).toISOString() !== asOf) {
    throw new Error("Paired evidence status requires a canonical inspection time");
  }
  let files;
  try { files = readdirSync(directory); } catch (error) { if (error.code !== "ENOENT") throw error; files = []; }
  const pairsById = new Map(files.flatMap((name) => {
    const match = ENTRY.exec(name);
    if (!match) return [];
    const capture = loadCapture({ directory, id: match[1], protocol, calendar, asOf });
    return [[capture.entry.id, capture]];
  }));
  const open = fundArchive.receipts.filter(({ entry }) => entry.kind === "open");
  const closes = new Map(marketInput?.market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const withoutWitness = [], witnessed = [];
  for (const { entry: { date, priorCloseDate, priorClose, cutoffLocal }, recordedAt } of open) {
    const witness = Number.isFinite(priorClose) && closes.get(priorCloseDate) === priorClose && captureHistory.some((capture) =>
      capture.status === "verified_saved_inputs" && capture.through >= priorCloseDate && capture.capturedAt <= recordedAt);
    if (!witness) withoutWitness.push({ date, expectedDate: priorCloseDate, status: "waiting_for_verified_pre_receipt_ndx" });
    else witnessed.push({ date, priorCloseDate, cutoffIso: new Date(date + "T" + cutoffLocal + ":00+08:00").toISOString() });
  }
  const captures = [...pairsById.values()].map(({ entry }) => ({ ...entry, latestVxnObservationDay: entry.latestCommonDate }));
  const materialize = (buffered) => {
    if (!marketInput) return [...withoutWitness];
    const selected = (id) => {
      const { entry, common } = pairsById.get(id);
      return buffered ? common.filter(({ date }) => date < entry.expectedVxnObservationDay) : common;
    };
    const candidates = buffered ? captures.map((c) => ({ ...c, latestVxnObservationDay: selected(c.id).at(-1)?.date })) : captures;
    const [absolute, relative] = ["value", "ratio"].map((key) => summarizeCapturedRanks({
      ...marketInput, pairs: witnessed, captures: candidates,
      readObservations: ({ id }) => selected(id).map((row) => ({ date: row.date, value: row[key] }))
    }));
    return [...absolute.details.map((day, i) => {
      const ratio = relative.details[i];
      if (day.date !== ratio.date || day.captureId !== ratio.captureId || day.status !== ratio.status ||
          day.observedOn !== ratio.observedOn || day.observations !== ratio.observations) {
        throw new Error("Absolute and relative ranks must use the same pre-cutoff pair and observation dates");
      }
      const { percentile, high, ...shared } = day;
      return { ...shared, ...(Number.isFinite(percentile) ? { vxnPercentile: percentile, vxnVixPercentile: ratio.percentile } : {}) };
    }), ...withoutWitness].sort((a, b) => a.date.localeCompare(b.date));
  };
  const details = materialize(false);
  const ranked = details.filter(({ status }) => status === "ranked_from_cutoff_snapshot");
  return { scope: "paired_prospective_coverage_only_no_strategy_scoring",
    status: localDay(asOf) < protocol.start ? "awaiting_start" : "coverage_only", start: protocol.start, asOf,
    localCaptures: captures.length, archivedOpenReceipts: open.length, unverifiedFundReceipt: Boolean(fundArchive.firstUnarchived),
    rankedDays: ranked.length, rankedAtExpectedSession: ranked.filter(({ lagSessions }) => lagSessions === 0).length,
    rankedWithOneSessionBuffer: ranked.filter(({ lagSessions }) => lagSessions === 1).length,
    details, ...(includeConservative ? { conservativeDetails: materialize(true) } : {}), authorizesChange: false };
}
