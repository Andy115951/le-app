const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const { buildTopUpForward, parseFredNdxCsv, digest } = require("./top-up-forward");
const { buildTopUpLocalForward } = require("./top-up-local-forward");

const HASH = /^[0-9a-f]{64}$/;
const SOURCE = "https://fred.stlouisfed.org/series/NASDAQ100";

function verifiedBytes(path, expected, label) {
  let raw;
  try { raw = readFileSync(path); }
  catch (error) {
    if (error.code === "ENOENT") throw new Error("Archived " + label + " is missing");
    throw error;
  }
  if (digest(raw) !== expected) throw new Error("Archived " + label + " does not match its content hash");
  return raw;
}

function readForwardArchive({ directory, journal, feed, localDip }) {
  const lastCapture = journal?.captures?.at(-1);
  if (!lastCapture) return { status: "journal_not_initialized" };
  const index = join(directory, "validated");
  let files;
  try { files = readdirSync(index).filter((name) => name.endsWith(".json")); }
  catch (error) { if (error.code !== "ENOENT") throw error; files = []; }
  const feedHash = digest(JSON.stringify(feed)), challengerHash = digest(JSON.stringify(localDip));
  const captures = new Map(journal.captures.map((capture) => [capture.hash, capture]));
  const matching = [];
  for (const file of files.sort()) {
    const recordHash = file.slice(0, -5);
    if (!HASH.test(recordHash)) throw new Error("Unexpected name in the validated evidence index");
    const r = JSON.parse(verifiedBytes(join(index, file), recordHash, "validation record").toString("utf8"));
    if (r?.version !== 1 || r.source !== SOURCE || r.protocolSha256 !== feedHash || r.challengerSha256 !== challengerHash ||
        !HASH.test(r.csvSha256 ?? "") || !HASH.test(r.calendarSha256 ?? "") || !Number.isSafeInteger(r.validationSessions) ||
        r.validationSessions < 0 || !captures.has(r.captureSha256) || captures.get(r.captureSha256).through !== r.through) {
      throw new Error("Archived validation record does not belong to these frozen protocols or captures");
    }
    if (r.captureSha256 === lastCapture.hash) matching.push({ ...r, recordHash });
  }
  if (!matching.length) return { status: "latest_capture_has_no_archive", through: lastCapture.through };
  const replays = matching.map((record) => {
    const inputs = join(directory, "inputs");
    const csv = verifiedBytes(join(inputs, record.csvSha256 + ".csv"), record.csvSha256, "FRED CSV");
    const calendar = verifiedBytes(join(inputs, record.calendarSha256 + ".json"), record.calendarSha256, "trading calendar");
    const market = parseFredNdxCsv(csv.toString("utf8"));
    const calendarExtension = JSON.parse(calendar.toString("utf8"));
    const capturedAt = lastCapture.capturedAt;
    const v1 = buildTopUpForward({ protocol: feed, market, capturedAt, calendarExtension, journal });
    const v2 = buildTopUpLocalForward({ protocol: localDip, feedProtocol: feed, feedJournal: journal, market, capturedAt, calendarExtension });
    if (v1.journal.captures.at(-1)?.hash !== record.captureSha256 || v2.feedCaptureSha256 !== record.captureSha256 ||
        v1.report.through !== record.through || v2.through !== record.through ||
        v1.report.validationSessions !== record.validationSessions || v2.validationSessions !== record.validationSessions) {
      throw new Error("Archived inputs do not reproduce their frozen validation record");
    }
    return { record, market, calendarExtension };
  });
  const { record, market, calendarExtension } = replays.reduce((selected, value) =>
    value.calendarExtension.verifiedThrough > selected.calendarExtension.verifiedThrough ? value : selected);
  return { status: "verified_offline_replay", through: record.through, validationSessions: record.validationSessions,
    matchingRecords: matching.length, recordSha256: record.recordHash, market, calendarExtension };
}

module.exports = { readForwardArchive };
