const { checkPriorClose } = require("./qdii-prior-close");
const { isDate } = require("./drawdown-vxn-study");
const { archivePublicBytes } = require("./qdii-forward-sources");
const { fetchSouthernStatus } = require("./qdii-southern-daily-packet");
const { readSouthernStatusBytes } = require("./qdii-southern-preflight");
const { fetchNasdaqNdxEod, readNasdaqNdxEod } = require("./nasdaq-ndx-eod");
const { fetchFredCsv } = require("../scripts/study-top-up-forward-refresh");
const { parseFredNdxCsv } = require("./top-up-forward");

function checkedTime(clock) {
  const stamp = clock(), ms = Date.parse(stamp);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== stamp) throw new Error("A verified local capture clock is required");
  return { stamp, day: new Date(ms + 8 * 3600000).toISOString().slice(0, 10), ms };
}

async function capturePublicObservation({ directory, calendar, from, clock = () => new Date().toISOString(),
  loadFred = fetchFredCsv, loadNasdaq = fetchNasdaqNdxEod, loadSouthern = fetchSouthernStatus } = {}) {
  const start = checkedTime(clock), date = start.day;
  const cutoff = Date.parse(date + "T15:00:00+08:00");
  const weekday = new Date(date).getUTCDay();
  if (!isDate(from) || date < from || !isDate(calendar?.calendarVerifiedThrough) || date > calendar.calendarVerifiedThrough ||
      !Array.isArray(calendar.closedDates) || calendar.closedDates.includes(date) || !weekday || weekday === 6 || start.ms >= cutoff) {
    throw new Error("Capture requires today's verified calendar window before the reference cutoff");
  }
  const prior = checkPriorClose({ date, asOf: start.stamp, calendar });
  if (prior.status !== "prior_close_not_available" || !isDate(prior.expectedDate)) {
    throw new Error("Wait until the required prior Nasdaq session has closed");
  }
  const expectedDate = prior.expectedDate;
  const [fredBytes, ndxPacket, dealingBytes] = await Promise.all([
    loadFred(expectedDate), loadNasdaq(expectedDate), loadSouthern()
  ]);
  const end = checkedTime(clock);
  if (end.ms < start.ms || end.day !== date || end.ms >= cutoff) {
    throw new Error("Public inputs crossed the reference cutoff or the local clock changed; nothing saved");
  }
  const officialEod = readNasdaqNdxEod(ndxPacket.bytes, expectedDate);
  const officialPublicStatus = readSouthernStatusBytes(dealingBytes);
  const fred = parseFredNdxCsv(new TextDecoder("utf-8", { fatal: true }).decode(fredBytes)).at(-1);
  if (!fred || fred.date > expectedDate || officialPublicStatus.publishedOn !== date ||
      officialEod.date !== ndxPacket.close?.date || officialEod.adjustedClose !== ndxPacket.close?.adjustedClose) {
    throw new Error("Public responses do not match today's expected sources");
  }
  const fredPriorStatus = checkPriorClose({ date, asOf: start.stamp, calendar, actualDate: fred.date });
  const rawSha256 = Object.fromEntries([["ndx", ndxPacket.bytes, "nasdaq-ndx-eod.json"], ["dealing", dealingBytes, "southern-status.json"],
    ["fred", fredBytes, "fred-ndx.csv"]].map(([name, bytes, suffix]) => [name, archivePublicBytes(directory, bytes, suffix).sha256]));
  const report = { kind: "public_source_reference_not_cutoff_evidence", startedAt: start.stamp, observedAt: end.stamp, date, expectedDate,
    officialEod, officialPublicStatus, fredPriorStatus, rawSha256, scoringJournalWritten: false, receiptWritten: false, canBackdate: false };
  const { sha256 } = archivePublicBytes(directory, Buffer.from(JSON.stringify(report, null, 2) + "\n"), "observation.json");
  return { ...report, observationSha256: sha256, fredThrough: fred.date,
    rawFredComparison: fred.date !== expectedDate ? "not_yet_present" : fred.adjustedClose === officialEod.adjustedClose ? "matched" : "mismatch",
    createsCutoffEvidence: false };
}

module.exports = { capturePublicObservation };
