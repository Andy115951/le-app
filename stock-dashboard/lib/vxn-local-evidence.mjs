import { closeSync, constants, fstatSync, openSync, readSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseAuthorizedVxnCsv, parseVxnCsv } from "./vxn-trend.mjs";
import sources from "./qdii-forward-sources.js";
import availability from "./qdii-prior-close.js";
import drafts from "./qdii-southern-open-draft.js";
import forward from "./top-up-forward.js";
import { summarizeCapturedRanks } from "./vxn-local-rank.mjs";

const MAX_BYTES = 512 * 1024;
const SHA_NAME = /^([a-f0-9]{64})\.vxn-capture\.json$/;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const FORMATS = { fred: parseVxnCsv, authorized: parseAuthorizedVxnCsv };
const iso = (str) => typeof str === "string" && Number.isFinite(Date.parse(str)) && new Date(str).toISOString() === str;
const shanghai = (str) => new Date(Date.parse(str) + 8 * 3600000).toISOString();
const now = () => new Date().toISOString();
const readText = (bytes) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const ny = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function nyClock(instant) {
  const p = Object.fromEntries(ny.formatToParts(new Date(instant)).map(({ type, value }) => [type, value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

export function buildVxnCapture({ protocol, calendar, format, cutoffLocal, capturedAt, snapshotSha256, bytes }) {
  if (protocol?.shareCode !== "021000" || !iso(capturedAt) || !Object.hasOwn(FORMATS, format) || !TIME.test(cutoffLocal) || cutoffLocal > "15:00" ||
      !/^[a-f0-9]{64}$/.test(snapshotSha256 ?? "")) throw new Error("Use a declared local cutoff at or before 15:00 and a supported snapshot format");
  const local = shanghai(capturedAt), date = local.slice(0, 10);
  if (date < protocol.start || ![1, 2, 3, 4, 5].includes(new Date(date).getUTCDay()) || calendar.closedDates.includes(date)) {
    throw new Error("This date is outside the local evidence window or not an eligible exchange weekday");
  }
  if (local.slice(11, 16) >= cutoffLocal) throw new Error("No local VXN capture at or after the declared cutoff");
  const observations = FORMATS[format](readText(bytes));
  const seen = observations.at(-1).date;
  const { status, expectedDate } = availability.checkPriorClose({ date, asOf: capturedAt, calendar, actualDate: seen });
  if (!expectedDate || status === "awaiting_prior_us_close" || nyClock(capturedAt) < expectedDate + "T16:15") {
    throw new Error("Wait for the expected VXN session to end on a verified calendar");
  }
  if (seen > expectedDate) throw new Error("The snapshot contains a later session than this cutoff can observe");
  return { version: 1, scope: "local_capture_not_provider_timestamp_or_trial_score", protocolId: protocol.id, date, capturedAt, cutoffLocal,
    format, snapshotSha256, expectedVxnObservationDay: expectedDate, latestVxnObservationDay: seen,
    availability: seen === expectedDate ? "expected_session_present_locally" : "expected_session_absent_from_snapshot" };
}

function readLocalSnapshot(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_BYTES) throw new Error("Need a regular local CSV of at most 512 KB");
    const bytes = Buffer.alloc(stat.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const n = readSync(fd, bytes, size, bytes.length - size);
      if (!n) break;
      size += n;
    }
    if (size !== stat.size) throw new Error("Snapshot changed size during capture");
    return bytes.subarray(0, size);
  } finally {
    closeSync(fd);
  }
}

export function captureLocalVxn({ directory, file, format, cutoffLocal, protocol, calendar, clock = now }) {
  const started = clock(), bytes = readLocalSnapshot(file), capturedAt = clock();
  if (capturedAt < started) throw new Error("Local clock moved backward during capture");
  const snapshotSha256 = forward.digest(bytes);
  const receipt = buildVxnCapture({ protocol, calendar, format, cutoffLocal, capturedAt, snapshotSha256, bytes });
  sources.archivePublicBytes(join(directory, "inputs"), bytes, "vxn.csv");
  const { sha256: id } = sources.archivePublicBytes(directory, Buffer.from(JSON.stringify(receipt) + "\n"), "vxn-capture.json");
  return { id, ...receipt };
}

export function inspectLocalVxn({ directory, id, protocol, calendar, asOf }) {
  const stored = JSON.parse(readText(drafts.readPinned(directory, id, "vxn-capture.json", 4096).bytes));
  const bytes = drafts.readPinned(join(directory, "inputs"), stored.snapshotSha256, "vxn.csv", MAX_BYTES).bytes;
  const { cutoffLocal, format, snapshotSha256, capturedAt } = stored;
  if (!iso(asOf) || capturedAt > asOf) throw new Error("Local capture timestamp is after this inspection");
  const verified = buildVxnCapture({ protocol, calendar, capturedAt, cutoffLocal, format, snapshotSha256, bytes });
  if (JSON.stringify(stored) !== JSON.stringify(verified)) throw new Error("Local capture metadata is not reproducible from the pinned CSV");
  return { id, ...verified };
}

function readAllCaptures({ directory, protocol, calendar, asOf }) {
  let names;
  try { names = readdirSync(directory); } catch (error) { if (error.code !== "ENOENT") throw error; names = []; }
  return names.flatMap((name) => {
    const match = SHA_NAME.exec(name);
    return match ? [inspectLocalVxn({ directory, id: match[1], protocol, calendar, asOf })] : [];
  });
}

export function summarizeLocalVxn({ directory, protocol, calendar, asOf, fundReceipts, rankInput }) {
  const captures = readAllCaptures({ directory, protocol, calendar, asOf });
  const findCaptured = (date) => captures.filter((c) => c.date === date);
  const open = fundReceipts.map(({ entry }) => entry).filter(({ kind }) => kind === "open");
  const pairs = open.map(({ date, cutoffLocal, priorCloseDate }) => {
    const sameDay = findCaptured(date);
    const byCutoff = sameDay.filter((r) => shanghai(r.capturedAt).slice(11, 16) < cutoffLocal && r.expectedVxnObservationDay === priorCloseDate);
    const present = byCutoff.filter(({ availability }) => availability === "expected_session_present_locally")
      .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
    return { date, status: present.length ? "paired_present_before_recorded_cutoff" : byCutoff.length ? "paired_snapshot_without_expected_session" :
      sameDay.length ? "no_capture_meets_recorded_cutoff" : "no_local_capture", firstPresentCaptureAt: present[0]?.capturedAt ?? null };
  });
  const rank = rankInput ? summarizeCapturedRanks({ ...rankInput, captures,
    pairs: open.map(({ date, cutoffLocal, priorCloseDate }) => ({ date, priorCloseDate,
      cutoffIso: new Date(`${date}T${cutoffLocal}:00+08:00`).toISOString() })),
    readObservations: ({ format, snapshotSha256 }) => FORMATS[format](readText(drafts.readPinned(join(directory, "inputs"),
      snapshotSha256, "vxn.csv", MAX_BYTES).bytes)) }) : null;
  return { scope: "local_point_in_time_coverage_only_no_frozen_scoring", asOf, start: protocol.start,
    status: shanghai(asOf).slice(0, 10) < protocol.start ? "awaiting_start" : "local_capture_coverage",
    localCaptures: captures.length, datesWithLocalCapture: new Set(captures.map(({ date }) => date)).size,
    pairedPresentDays: pairs.filter(({ status }) => status === "paired_present_before_recorded_cutoff").length, pairs, authorizesChange: false,
    ...(rank ? { rank } : {}) };
}
