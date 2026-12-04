const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const { isDate } = require("./drawdown-vxn-study");
const { parseFredNdxCsv, digest, seriesHash, completedCloseThrough } = require("./top-up-forward");
const { nasdaqEodReconciliation } = require("./qdii-nasdaq-eod-reconciliation");

// The shallow-one trial pins the original lineage module; this audit does not change its scorer.
const HASH = /^[0-9a-f]{64}$/;
const isWeekday = (date) => [1, 2, 3, 4, 5].includes(new Date(date).getUTCDay());

function readChecked(path, sha256) {
  const bytes = readFileSync(path);
  if (digest(bytes) !== sha256) throw new Error("Capture artifact does not match its content hash");
  return bytes.toString("utf8");
}

function agreesWithCapturedCalendar(extension, verifiedExtension, frozenThrough, capturedThrough) {
  if (!isDate(extension?.verifiedThrough) || extension.verifiedThrough <= frozenThrough ||
      capturedThrough > extension.verifiedThrough || !Array.isArray(extension.closedDates) ||
      new Set(extension.closedDates).size !== extension.closedDates.length ||
      extension.closedDates.some((date) => !isDate(date) || date <= frozenThrough ||
        date > extension.verifiedThrough || !isWeekday(date))) return false;
  // The latest replay already proved this numeric prefix against its effective calendar.
  const usedClosures = ({ closedDates }) => closedDates.filter((date) => date <= capturedThrough).sort().join(",");
  return usedClosures(extension) === usedClosures(verifiedExtension);
}

function auditSavedCaptureInputs({ directory, journal, feed, localDip, verifiedArchive }) {
  if (verifiedArchive?.status !== "verified_offline_replay" || !journal?.captures?.length ||
      journal.captures.at(-1).through !== verifiedArchive.through || !verifiedArchive.calendarExtension) {
    throw new Error("Replay the latest archived capture before checking historical inputs");
  }
  const index = join(directory, "validated"), inputs = join(directory, "inputs");
  const records = new Map(journal.captures.map(({ hash }) => [hash, []]));
  const feedHash = digest(JSON.stringify(feed)), localDipHash = digest(JSON.stringify(localDip));
  for (const name of readdirSync(index).filter((file) => file.endsWith(".json")).sort()) {
    const recordHash = name.slice(0, -5);
    if (!HASH.test(recordHash)) throw new Error("Unexpected capture validation filename");
    const row = JSON.parse(readChecked(join(index, name), recordHash));
    if (!records.has(row?.captureSha256) || row.version !== 1 || row.source !== "https://fred.stlouisfed.org/series/NASDAQ100" ||
        row.protocolSha256 !== feedHash || row.challengerSha256 !== localDipHash ||
        !HASH.test(row.csvSha256 ?? "") || !HASH.test(row.calendarSha256 ?? "")) {
      throw new Error("Capture validation record has the wrong source or protocol");
    }
    records.get(row.captureSha256).push(row);
  }
  return journal.captures.map((capture) => {
    const rows = records.get(capture.hash);
    const verifiedRecords = rows.filter((row) => {
      try {
        // The latest replay has already verified the numeric prefix and hash chain.
        const market = parseFredNdxCsv(readChecked(join(inputs, row.csvSha256 + ".csv"), row.csvSha256));
        const calendar = JSON.parse(readChecked(join(inputs, row.calendarSha256 + ".json"), row.calendarSha256));
        return row.through === capture.through && market.at(-1)?.date === capture.through &&
          market.length === capture.sessions && seriesHash(market) === capture.marketSha256 &&
          capture.through <= completedCloseThrough(capture.capturedAt) &&
          agreesWithCapturedCalendar(calendar, verifiedArchive.calendarExtension, feed.calendar.verifiedThrough, capture.through) &&
          market.filter(({ date }) => date >= feed.start).length === row.validationSessions;
      } catch {
        return false;
      }
    }).length;
    return { captureSha256: capture.hash, through: capture.through, capturedAt: capture.capturedAt,
      status: verifiedRecords ? "verified_saved_inputs" : rows.length ? "archive_unusable" : "no_archive",
      verifiedRecords, unusableRecords: rows.length - verifiedRecords };
  });
}

function auditCaptureLineage({ captureHistory, market, qdiiArchives }) {
  if (!captureHistory?.length || !market?.length || !Array.isArray(qdiiArchives)) {
    throw new Error("Capture lineage requires the verified local index archive and its historical inputs");
  }
  const closes = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const cohorts = qdiiArchives.map(({ protocol, archive }) => {
    const allOpens = archive.receipts.filter(({ entry }) => entry.kind === "open" && entry.date >= protocol.start);
    const eod = new Map(nasdaqEodReconciliation({ receipts: allOpens, nasdaqEodDates: archive.nasdaqEodDates, market })
      .map(({ date, status }) => [date, status]));
    const opens = allOpens.map(({ recordedAt, entry }) => {
      const { date, priorCloseDate } = entry;
      const earlier = captureHistory.filter(({ through, capturedAt }) => through >= priorCloseDate && capturedAt <= recordedAt);
      const witness = earlier.find(({ status }) => status === "verified_saved_inputs") ?? earlier[0];
      const linked = { date, priorCloseDate, witnessThrough: witness?.through ?? null,
        witnessCaptureSha256: witness?.captureSha256 ?? null,
        ...(eod.has(date) ? { nasdaqEod: { sourceVerified: true, fredStatus: eod.get(date) } } : {}) };
      if (!witness) return { ...linked, status: "no_pre_receipt_capture" };
      if (closes.get(priorCloseDate) !== entry.priorClose) return { ...linked, status: "close_not_reconciled" };
      if (witness.status !== "verified_saved_inputs") {
        return { ...linked, status: "historical_capture_inputs_unverified", archiveStatus: witness.status };
      }
      return { ...linked, status: "linked_to_saved_inputs" };
    });
    const linked = opens.filter(({ status }) => status === "linked_to_saved_inputs").length;
    return { protocolId: protocol.id, start: protocol.start,
      status: archive.firstUnarchived ? "fund_source_prefix_incomplete" :
        !opens.length ? "no_open_receipts" : linked === opens.length ? "verified_local_links" : "capture_link_gaps",
      openReceipts: opens.length, linked, firstUnarchived: archive.firstUnarchived ?? null, opens };
  });
  return { scope: "read_only_local_capture_lineage_not_external_timestamp_or_forward_score",
    captureCount: captureHistory.length,
    unverifiedCaptures: captureHistory.filter(({ status }) => status !== "verified_saved_inputs").length,
    captures: captureHistory, cohorts };
}

module.exports = { auditCaptureLineage, auditSavedCaptureInputs };
