const { randomUUID } = require("node:crypto");
const { closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { isDate } = require("../lib/drawdown-vxn-study");
const { completedCloseThrough, digest, parseFredNdxCsv, seriesHash } = require("../lib/top-up-forward");
const { readForwardArchive } = require("../lib/top-up-forward-archive");
const { defaultCalendar } = require("./study-top-up-forward-bundle");
const { stageForwardCapture } = require("./stage-top-up-forward-capture");
const feed = require("../research-protocols/top-up-forward-v1.json");
const localDip = require("../research-protocols/top-up-local-forward-v2.json");

const FRED = "https://fred.stlouisfed.org/graph/fredgraph.csv";
const SOURCE_PAGE = "https://fred.stlouisfed.org/series/NASDAQ100";
const SUPPORTED_SINCE = "1986-01-02";
const MAX_BYTES = 2 * 1024 * 1024;
const archiveRoot = join(__dirname, "..", ".local-research", "forward-evidence");
const defaultJournal = join(dirname(archiveRoot), "top-up-forward-v1.journal.json");
const journalSha = (bytes) => bytes ? digest(bytes) : null;
const jsonBytes = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const isSha = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const lockKind = "verified-forward-refresh";

class FredUnavailableError extends Error {}

async function fetchFredCsv(through, fetcher = fetch) {
  if (!isDate(through) || through < SUPPORTED_SINCE) throw new Error("Invalid requested FRED coverage");
  const url = new URL(FRED);
  url.search = new URLSearchParams({ id: "NASDAQ100", cosd: SUPPORTED_SINCE, coed: through }).toString();
  let response;
  try {
    response = await fetcher(url, {
      redirect: "error", credentials: "omit", headers: { Accept: "text/csv" }, signal: AbortSignal.timeout(30000)
    });
  } catch (cause) {
    throw new FredUnavailableError("FRED download could not reach the public endpoint", { cause });
  }
  if (!response.ok || !response.body) {
    const temporary = response.status === 408 || response.status === 429 || response.status >= 500;
    const Failure = temporary ? FredUnavailableError : Error;
    throw new Failure(`FRED download failed (HTTP ${response.status})`);
  }
  let bytes = 0;
  const chunks = [];
  try {
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > MAX_BYTES) break;
      chunks.push(Buffer.from(chunk));
    }
  } catch (cause) {
    if (bytes <= MAX_BYTES) throw new FredUnavailableError("FRED download was interrupted", { cause });
  }
  if (bytes > MAX_BYTES) throw new Error("FRED response exceeded the CSV size limit");
  const data = Buffer.concat(chunks);
  let rows;
  try {
    rows = parseFredNdxCsv(new TextDecoder("utf-8", { fatal: true }).decode(data));
  } catch (error) {
    throw new Error("FRED response was not a valid NASDAQ100 CSV", { cause: error });
  }
  if (rows[0]?.date !== SUPPORTED_SINCE || rows.at(-1).date > through) {
    throw new Error("FRED did not return the requested bounded history");
  }
  return data;
}

function writeSynced(path, data) {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function putImmutable(root, data, suffix) {
  const hash = digest(data);
  const target = join(root, `${hash}.${suffix}`);
  const temp = join(root, `.${randomUUID()}.tmp`);
  try {
    writeSynced(temp, data);
    try {
      // Install only complete files. A second process can reuse, but never replace, existing bytes.
      linkSync(temp, target);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (!readFileSync(target).equals(data)) throw new Error("An existing evidence file does not match its content hash");
    }
  } finally {
    try { unlinkSync(temp); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return { hash, path: target };
}

function readOptional(path) {
  try { return readFileSync(path); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

function replaceDurably(path, data) {
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    writeSynced(temp, data);
    renameSync(temp, path);
  } finally {
    try { unlinkSync(temp); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}

function withJournalLock(journalPath, work) {
  mkdirSync(dirname(journalPath), { recursive: true, mode: 0o700 });
  const lock = journalPath + ".lock";
  const fd = openSync(lock, "wx", 0o600);
  try {
    writeFileSync(fd, jsonBytes({ kind: lockKind, pid: process.pid }));
    fsyncSync(fd);
    return work();
  }
  finally { closeSync(fd); unlinkSync(lock); }
}

function reclaimDeadRefreshLock(journalPath) {
  const lock = journalPath + ".lock";
  const guard = lock + ".recover";
  mkdirSync(dirname(journalPath), { recursive: true, mode: 0o700 });
  const fd = openSync(guard, "wx", 0o600);
  try {
    let snapshot;
    try { snapshot = lstatSync(lock); }
    catch (error) { if (error.code === "ENOENT") return false; throw error; }
    if (!snapshot.isFile() || snapshot.size > 256) throw new Error("Unrecognized journal lock; refusing to remove it");
    let owner;
    try { owner = JSON.parse(readFileSync(lock)); }
    catch { throw new Error("The journal lock is not a recognized refresh lock; refusing to remove it"); }
    if (owner?.kind !== lockKind || !Number.isSafeInteger(owner.pid) || owner.pid <= 0) {
      throw new Error("The journal lock is not a recognized refresh lock; refusing to remove it");
    }
    try { process.kill(owner.pid, 0); }
    catch (error) {
      if (error.code !== "ESRCH") throw error;
      const latest = lstatSync(lock);
      if (latest.ino !== snapshot.ino || latest.dev !== snapshot.dev) throw new Error("The journal lock changed during recovery");
      unlinkSync(lock);
      return true;
    }
    throw new Error("The forward refresh lock belongs to a running process");
  } finally { closeSync(fd); unlinkSync(guard); }
}

function pendingCapturePath(directory) {
  return join(directory, ".pending-refresh.json");
}

function recoverLocked(directory, journalPath) {
  const path = pendingCapturePath(directory);
  const bytes = readOptional(path);
  if (!bytes) return { status: "no_pending_refresh" };
  const { version, previous, next, record, recordSha256 } = JSON.parse(bytes);
  if (version !== 1 || (previous !== null && !isSha(previous)) || !isSha(next) || previous === next ||
      !record || !isSha(recordSha256) || digest(jsonBytes(record)) !== recordSha256) {
    throw new Error("Pending market refresh cannot be safely reconciled");
  }
  const current = readOptional(journalPath);
  if (journalSha(current) === previous) {
    unlinkSync(path);
    return { status: "discarded_uncommitted_refresh" };
  }
  if (journalSha(current) !== next) throw new Error("Pending market refresh does not match the current journal");
  const journal = JSON.parse(current);
  const capture = journal.captures.at(-1);
  if (journal.protocolSha256 !== record.protocolSha256 || capture.hash !== record.captureSha256 || capture.through !== record.through) {
    throw new Error("Pending market refresh does not match the committed capture");
  }
  for (const [hash, suffix] of [[record.csvSha256, "csv"], [record.calendarSha256, "json"]]) {
    if (!isSha(hash) || digest(readFileSync(join(directory, "inputs", hash + "." + suffix))) !== hash) {
      throw new Error("Pending market refresh has missing or changed original inputs");
    }
  }
  const saved = putImmutable(join(directory, "validated"), jsonBytes(record), "json");
  unlinkSync(path);
  return { status: "recovered_original_capture", archivedEvidenceSha256: saved.hash };
}

function recoverForward({ directory = archiveRoot, journalPath = defaultJournal, reclaimDeadLock = false } = {}) {
  if (reclaimDeadLock) reclaimDeadRefreshLock(journalPath);
  return withJournalLock(journalPath, () => recoverLocked(directory, journalPath));
}

async function refreshForward({ calendarPath = defaultCalendar, directory = archiveRoot, asOf = new Date(),
  journalPath = defaultJournal, fetcher = fetch, stage = stageForwardCapture, afterJournalCommit = () => {},
  readArchive = readForwardArchive } = {}) {
  const recovery = recoverForward({ directory, journalPath });
  const upper = completedCloseThrough(asOf);
  const calendar = readFileSync(calendarPath);
  const { verifiedThrough } = JSON.parse(calendar.toString("utf8"));
  if (!isDate(verifiedThrough)) throw new Error("Calendar must provide a verifiedThrough date");
  const data = await fetchFredCsv(upper < verifiedThrough ? upper : verifiedThrough, fetcher);
  return archiveDownloadedForward({ data, calendar, directory, journalPath, stage, afterJournalCommit, readArchive, recovery });
}

function archiveDownloadedForward({ data, calendar, directory = archiveRoot, journalPath = defaultJournal,
  stage = stageForwardCapture, afterJournalCommit = () => {}, readArchive = readForwardArchive,
  recovery } = {}) {
  if (!Buffer.isBuffer(data) || !Buffer.isBuffer(calendar)) throw new Error("Retain the original downloaded FRED and calendar bytes");
  recovery ??= recoverForward({ directory, journalPath });
  const inputs = join(directory, "inputs");
  const records = join(directory, "validated");
  mkdirSync(inputs, { recursive: true, mode: 0o700 });
  mkdirSync(records, { recursive: true, mode: 0o700 });
  const csv = putImmutable(inputs, data, "csv");
  const savedCalendar = putImmutable(inputs, calendar, "json");
  return withJournalLock(journalPath, () => {
    recoverLocked(directory, journalPath);
    const previous = readOptional(journalPath);
    const { report, journalBytes } = stage(csv.path, savedCalendar.path, previous);
    return commitStaged({ directory, journalPath, previous, report, journalBytes, csv, savedCalendar, afterJournalCommit, recovery, readArchive });
  });
}

function reuseRetainedCapture(directory, previous, record, csv, readArchive) {
  const missing = () => new Error("No usable original archive for the existing capture; a later fetch cannot attest to earlier evidence");
  if (!previous) throw missing();
  const journal = JSON.parse(previous);
  const current = journal.captures?.at(-1);
  if (current?.hash !== record.captureSha256 || current.through !== record.through) throw missing();
  const archived = readArchive({ directory, journal, feed, localDip });
  if (archived.status !== "verified_offline_replay" || archived.through !== record.through ||
      !isSha(archived.recordSha256) || !archived.market?.length) throw missing();
  const oldBytes = readFileSync(join(directory, "validated", archived.recordSha256 + ".json"));
  if (digest(oldBytes) !== archived.recordSha256) throw new Error("The original validation record has changed");
  const original = JSON.parse(oldBytes);
  const matchingFields = ["version", "source", "through", "validationSessions", "calendarSha256",
    "protocolSha256", "challengerSha256", "captureSha256"];
  if (matchingFields.some((field) => original[field] !== record[field])) {
    throw new Error("Existing capture used different calendar or validation inputs; a later fetch cannot attest to earlier evidence");
  }
  const freshMarket = parseFredNdxCsv(readFileSync(csv.path, "utf8"));
  if (seriesHash(freshMarket) !== seriesHash(archived.market)) {
    throw new Error("Fetched closes differ from the retained capture; refusing to reuse its validation record");
  }
  return { archivedEvidenceSha256: archived.recordSha256, originalInputs: {
    csvSha256: original.csvSha256, calendarSha256: original.calendarSha256, capturedAt: current.capturedAt
  } };
}

function commitStaged({ directory, journalPath, previous, report, journalBytes, csv, savedCalendar, afterJournalCommit, recovery, readArchive }) {
  if (report?.inputSha256?.csv !== csv.hash || report.inputSha256?.calendar !== savedCalendar.hash ||
      !report.v1?.protocolSha256 || !report.v2?.protocolSha256 || !report.v2?.feedCaptureSha256) {
    throw new Error("The frozen reports did not verify the archived inputs");
  }
  const record = {
    version: 1, source: SOURCE_PAGE, through: report.through, validationSessions: report.validationSessions,
    csvSha256: csv.hash, calendarSha256: savedCalendar.hash, protocolSha256: report.v1.protocolSha256,
    challengerSha256: report.v2.protocolSha256, captureSha256: report.v2.feedCaptureSha256
  };
  const recordBytes = jsonBytes(record);
  const archivedEvidenceSha256 = digest(recordBytes);
  let retained = null;
  const records = join(directory, "validated");
  if (report.v1.appendedCapture === true) {
    const staged = JSON.parse(journalBytes);
    const prior = previous ? JSON.parse(previous).captures : [];
    const latest = staged.captures.at(-1);
    if (staged.captures.length !== prior.length + 1 || JSON.stringify(staged.captures.slice(0, -1)) !== JSON.stringify(prior) ||
        staged.protocolSha256 !== record.protocolSha256 || latest.hash !== record.captureSha256 || latest.through !== record.through) {
      throw new Error("Staged verification did not preserve and extend the journal by one capture");
    }
    replaceDurably(pendingCapturePath(directory), jsonBytes({ version: 1, previous: journalSha(previous),
      next: journalSha(journalBytes), recordSha256: archivedEvidenceSha256, record }));
    replaceDurably(journalPath, journalBytes);
    afterJournalCommit();
    putImmutable(records, recordBytes, "json");
    unlinkSync(pendingCapturePath(directory));
  } else {
    const existing = readOptional(join(records, archivedEvidenceSha256 + ".json"));
    if (existing && !existing.equals(recordBytes)) throw new Error("An existing evidence file does not match its content hash");
    if (!existing) retained = reuseRetainedCapture(directory, previous, record, csv, readArchive);
  }
  return { ...report, archivedEvidenceSha256: retained?.archivedEvidenceSha256 ?? archivedEvidenceSha256,
    ...(retained ? { originalInputsForExistingCapture: retained.originalInputs } : {}),
    ...(recovery.status === "no_pending_refresh" ? {} : { recovery }) };
}

if (require.main === module) {
  const [calendarPath, ...extra] = process.argv.slice(2);
  Promise.resolve().then(() => {
    if (extra.length) throw new Error("Usage: npm run study:top-up-forward-refresh -- [calendar-extension.json|--recover-local]");
    if (calendarPath === "--recover-local") return recoverForward({ reclaimDeadLock: true });
    return refreshForward({ calendarPath });
  }).then((report) => console.log(JSON.stringify(report, null, 2))).catch((error) => {
    console.error("Forward study refresh failed:", error.message);
    process.exitCode = 1;
  });
}

module.exports = { fetchFredCsv, refreshForward, archiveDownloadedForward, recoverForward, FredUnavailableError };
