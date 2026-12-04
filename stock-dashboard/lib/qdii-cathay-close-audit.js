const { constants, openSync, closeSync, fstatSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { parseFredNdxCsv, digest } = require("./top-up-forward");
const { FRED_SOURCE, checkPriorClose, defaultPriorCloseCalendar } = require("./qdii-prior-close");
const { makeReceipt } = require("./qdii-forward-shadow");
const { recordWithSources } = require("./qdii-forward-sources");
const { checkArchivedPriorClose, readPriorCloseEvidence } = require("./qdii-review-write-guard");
const cathayProtocol = require("../research-protocols/qdii-forward-shadow-v1.json");

const HOUR = 3600000, MAX_CSV = 2 * 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;

function auditCathayClose({ entry, recordedAt, bytes, calendar = defaultPriorCloseCalendar }) {
  const result = (status, expectedDate = null) => ({ status, expectedDate, verifiesFundAvailability: false, createsScore: false });
  const time = Date.parse(recordedAt);
  if (!Number.isFinite(time) || entry?.kind !== "open" || entry.shareCode !== "160213" ||
      !Number.isFinite(entry.priorClose) || entry.priorClose <= 0 ||
      entry.date !== new Date(time + 8 * HOUR).toISOString().slice(0, 10)) return result("not_a_same_day_open_receipt");
  const prior = checkPriorClose({ date: entry.date, asOf: recordedAt, calendar, actualDate: entry.priorCloseDate });
  if (prior.status !== "available") return result(prior.status, prior.expectedDate);
  let latest;
  try {
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_CSV) return result("invalid_fred_csv", prior.expectedDate);
    latest = parseFredNdxCsv(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).at(-1);
  } catch { return result("invalid_fred_csv", prior.expectedDate); }
  return result(latest?.date !== entry.priorCloseDate ? "attached_close_date_mismatch" :
    latest.adjustedClose !== entry.priorClose ? "attached_close_value_mismatch" :
      "attached_close_matches_receipt", prior.expectedDate);
}

function boundedRead(path, limit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd), { size } = stat;
    if (size < 1 || size > limit || !stat.isFile()) throw new Error("Expected a bounded regular file");
    const bytes = readFileSync(fd);
    if (bytes.length !== size) throw new Error("Input changed during read");
    return bytes;
  } finally { closeSync(fd); }
}

function auditCathayArchive({ directory, protocol, archive, asOf, calendar = defaultPriorCloseCalendar }) {
  const dateShanghai = new Date(Date.parse(asOf) + 8 * HOUR).toISOString().slice(0, 10);
  const report = (status, rows = []) => ({ status, dateShanghai, checkedOpenReceipts: rows.length,
    firstIssue: rows.find((row) => row.status !== "attached_close_matches_receipt") ?? null, rows,
    verifiesFundAvailability: false, createsScore: false, writesEvidence: false });
  if (protocol?.shareCode !== "160213" || !archive || !Array.isArray(archive.receipts)) return report("verification_unavailable");
  const rows = archive.receipts.filter(({ entry }) => entry.kind === "open" && entry.date <= dateShanghai).map((receipt) => {
    const { hash, entry, recordedAt } = receipt;
    const view = (status, expectedDate = null) => ({ date: entry.date, status, expectedDate });
    if (!SHA256.test(hash)) return view("invalid_receipt_reference");
    try {
      const packet = JSON.parse(boundedRead(join(directory, "source-receipts", hash + ".json"), 16384));
      const { sha256, ...payload } = packet;
      if (packet.receiptSha256 !== hash || packet.kind !== "open" || packet.date !== entry.date || packet.recordedAt !== recordedAt ||
          digest(Buffer.from(JSON.stringify(payload) + "\n")) !== sha256) return view("invalid_source_packet_binding");
      const ndx = packet.sources.filter(({ role }) => role === "ndx");
      if (ndx.length !== 1 || ndx[0].url !== FRED_SOURCE || !SHA256.test(ndx[0].sha256)) {
        return view("unsupported_or_ambiguous_ndx_attachment");
      }
      const bytes = boundedRead(join(directory, "source-objects", ndx[0].sha256), MAX_CSV);
      if (bytes.length !== ndx[0].size || digest(bytes) !== ndx[0].sha256) return view("invalid_attachment_binding");
      const checked = auditCathayClose({ entry, recordedAt, bytes, calendar });
      return view(checked.status, checked.expectedDate);
    } catch { return view("source_attachment_unavailable"); }
  });
  return report(archive.firstUnarchived ? "archive_prefix_incomplete" : rows.length ? "checked_open_receipts" : "no_open_receipts", rows);
}

function checkCathayInputFiles({ entryPath, csvPath, asOf }) {
  const entry = JSON.parse(boundedRead(entryPath, 16384));
  const checked = auditCathayClose({ entry, recordedAt: asOf, bytes: boundedRead(csvPath, MAX_CSV) });
  if (checked.status !== "attached_close_matches_receipt") return checked;
  try { makeReceipt({ protocol: cathayProtocol, receipts: [], entry, recordedAt: asOf }); }
  catch { return { ...checked, status: "invalid_or_expired_open_entry" }; }
  return checked;
}

function verifyCathayWriteArchive({ entry, protocol, recordedAt, ...archiveInputs }) {
  if (entry?.kind !== "open" || protocol?.shareCode !== "160213") throw new Error("Use the frozen Cathay protocol for opening evidence");
  makeReceipt({ protocol, receipts: [], entry, recordedAt });
  const label = "Cathay opening evidence";
  const inputs = readPriorCloseEvidence({ recordedAt, ...archiveInputs }, label);
  return { ...checkArchivedPriorClose({ entry, recordedAt, ...inputs }, label), calendar: inputs.calendar };
}

function recordCathayOpenWithCheckedClose({ directory, protocol, entry, manifest, resolveFile = (file) => file,
  clock = () => new Date().toISOString(), verifyPriorCapture }) {
  if (protocol?.shareCode !== "160213" || entry?.shareCode !== "160213" || entry?.kind !== "open" || !Array.isArray(manifest?.items)) {
    throw new Error("The checked Cathay recorder requires an open 160213 receipt and source manifest");
  }
  const ndx = manifest.items.filter((item) => item?.role === "ndx");
  if (ndx.length !== 1 || ndx[0].url !== FRED_SOURCE || typeof ndx[0].file !== "string" || !ndx[0].file.length) {
    throw new Error("Cathay open evidence requires exactly one original FRED NASDAQ100 attachment");
  }
  if (typeof verifyPriorCapture !== "function") throw new Error("Cathay open evidence requires an independent verified market archive");
  const startedAt = clock();
  const bytes = boundedRead(resolveFile(ndx[0].file), MAX_CSV), sha256 = digest(bytes);
  if (ndx[0].sha256 !== undefined && ndx[0].sha256 !== sha256) throw new Error("Cathay FRED attachment differs from the supplied hash");
  // The frozen writer checks the hash again on the exact bytes it will publish.
  const checkedManifest = { ...manifest, items: manifest.items.map((item) => item === ndx[0] ? { ...item, sha256 } : item) };
  let priorCapture;
  const receipt = recordWithSources({ directory, protocol, entry, manifest: checkedManifest, resolveFile,
    clock: () => {
      const checkedAt = clock();
      if (!(Date.parse(startedAt) <= Date.parse(checkedAt))) throw new Error("Local clock moved backward during Cathay verification");
      const { calendar, ...witness } = verifyPriorCapture(checkedAt) ?? {};
      if (!calendar || witness.priorCloseDate !== entry.priorCloseDate || typeof witness.captureSha256 !== "string" ||
          !SHA256.test(witness.captureSha256) ||
          !Number.isFinite(Date.parse(witness.capturedAt)) || Date.parse(witness.capturedAt) > Date.parse(checkedAt)) {
        throw new Error("Cathay open evidence needs a timely original market capture");
      }
      const checked = auditCathayClose({ entry, recordedAt: checkedAt, bytes, calendar });
      if (checked.status !== "attached_close_matches_receipt") throw new Error("Cathay FRED attachment check failed: " + checked.status);
      const recordedAt = clock();
      if (!(Date.parse(checkedAt) <= Date.parse(recordedAt))) throw new Error("Local clock moved backward during Cathay verification");
      priorCapture = witness;
      return recordedAt;
    } });
  return { ...receipt, priorCapture };
}

module.exports = { auditCathayClose, auditCathayArchive, checkCathayInputFiles, recordCathayOpenWithCheckedClose, verifyCathayWriteArchive };
