const { isDate } = require("./drawdown-vxn-study");
const { checkPriorClose, defaultPriorCloseCalendar } = require("./qdii-prior-close");
const { buildTopUpForward } = require("./top-up-forward");
const { readForwardArchive } = require("./top-up-forward-archive");
const { auditSavedCaptureInputs } = require("./top-up-capture-lineage-audit");

const CUTOFF = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const canonicalTime = (t) => typeof t === "string" && Number.isFinite(Date.parse(t)) && new Date(t).toISOString() === t;

function assertSouthernOpenRecordingDate(entry, calendar = defaultPriorCloseCalendar) {
  if (entry?.kind !== "open" || entry.shareCode !== "021000") return;
  if (isDate(entry.date) && ([0, 6].includes(new Date(entry.date).getUTCDay()) || calendar?.closedDates?.includes(entry.date))) {
    throw new Error("Southern I cannot record an open receipt on a scheduled Nasdaq closure");
  }
}

function assertReviewWriteWindow(entry, start, recordedAt) {
  if (entry?.kind !== "open" || entry.shareCode !== "021000" || !isDate(start) || !isDate(entry.date) || entry.date < start ||
      !CUTOFF.test(entry.cutoffLocal) || entry.cutoffLocal > "15:00" || !canonicalTime(recordedAt)) {
    throw new Error("Strict review recording requires a dated, same-day Southern I open receipt after the protocol start");
  }
  const shanghai = new Date(Date.parse(recordedAt) + 8 * 60 * 60_000).toISOString();
  if (shanghai.slice(0, 10) !== entry.date || shanghai.slice(11, 16) >= entry.cutoffLocal || shanghai.slice(11, 16) >= "15:00") {
    throw new Error("Strict review recording must be before the checked Shanghai cutoff on the receipt date");
  }
}

function checkArchivedPriorClose({ entry, recordedAt, calendar, market, earlierGaps, captureHistory }, label = "Strict review recording") {
  const close = checkPriorClose({ date: entry.date, asOf: recordedAt, calendar, actualDate: entry.priorCloseDate });
  if (close.status !== "available") throw new Error(label + " needs the expected completed prior Nasdaq session");
  if (earlierGaps.some((date) => date <= close.expectedDate)) {
    throw new Error(label + " has an earlier confirmed Nasdaq close missing from the archive");
  }
  const observed = market.find(({ date }) => date === close.expectedDate);
  if (!observed || observed.adjustedClose !== entry.priorClose) {
    throw new Error(label + " cannot reconcile the prior close to the source-verified market archive");
  }
  const retained = captureHistory.find(({ through, capturedAt, status }) =>
    status === "verified_saved_inputs" && through >= close.expectedDate && capturedAt <= recordedAt);
  if (!retained) throw new Error(label + " needs original market capture inputs verified before the receipt");
  return { priorCloseDate: close.expectedDate, captureSha256: retained.captureSha256, capturedAt: retained.capturedAt };
}

function checkReviewWriteEvidence(inputs) {
  const { entry, start, recordedAt, calendar } = inputs;
  assertReviewWriteWindow(entry, start, recordedAt);
  assertSouthernOpenRecordingDate(entry, calendar);
  return checkArchivedPriorClose(inputs);
}

function readPriorCloseEvidence({ recordedAt, directory, journal, feed, localDip }, label = "Strict review recording") {
  const verifiedArchive = readForwardArchive({ directory, journal, feed, localDip });
  const { market, calendarExtension } = verifiedArchive;
  if (!market) throw new Error(label + " cannot read the latest verified market archive");
  const captureHistory = auditSavedCaptureInputs({ directory, journal, feed, localDip, verifiedArchive });
  const report = buildTopUpForward({ protocol: feed, market, journal, capturedAt: recordedAt, calendarExtension }).report;
  return { market, earlierGaps: report.waitingForConfirmedCloses, captureHistory,
    calendar: { calendarVerifiedThrough: report.calendarVerifiedThrough,
      closedDates: [...feed.calendar.closedDates, ...(calendarExtension?.closedDates ?? [])] } };
}

function verifyReviewWriteArchive({ entry, start, recordedAt, ...archiveInputs }) {
  assertReviewWriteWindow(entry, start, recordedAt);
  return checkReviewWriteEvidence({ entry, start, recordedAt, ...readPriorCloseEvidence({ recordedAt, ...archiveInputs }) });
}

function reviewRecordingClock({ entry, start, verify, clock = () => new Date().toISOString() }) {
  return () => {
    const before = clock();
    assertReviewWriteWindow(entry, start, before);
    verify(before);
    const recordedAt = clock();
    if (recordedAt < before) throw new Error("Local clock moved backward during review write verification");
    assertReviewWriteWindow(entry, start, recordedAt);
    return recordedAt;
  };
}

module.exports = { assertSouthernOpenRecordingDate, assertReviewWriteWindow, checkReviewWriteEvidence,
  verifyReviewWriteArchive, reviewRecordingClock, checkArchivedPriorClose, readPriorCloseEvidence };
