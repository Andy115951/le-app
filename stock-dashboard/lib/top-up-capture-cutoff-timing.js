const { isDate } = require("./drawdown-vxn-study");
const { checkPriorClose } = require("./qdii-prior-close");

const DAY = 86_400_000, HOUR = 3_600_000;
const isCutoff = (value) => typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) && value <= "15:00";
const iso = (value) => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

function auditCaptureCutoffTiming({ from, through, asOf, hypotheticalCutoff = "15:00", calendar, market, captures, receipts }) {
  if (!isDate(from) || !isDate(through) || !iso(asOf) || !isCutoff(hypotheticalCutoff) || !isDate(calendar?.calendarVerifiedThrough) ||
      !Array.isArray(calendar.closedDates) || !Array.isArray(market) || !Array.isArray(captures) || !Array.isArray(receipts)) {
    throw new Error("Use a valid date range and verified local evidence");
  }
  const today = new Date(Date.parse(asOf) + 8 * HOUR).toISOString().slice(0, 10);
  const duration = (Date.parse(through) - Date.parse(from)) / DAY;
  if (duration < 0 || duration > 91 || through > today || through > calendar.calendarVerifiedThrough) {
    throw new Error("Use at most 92 non-future dates within the verified calendar");
  }
  if (captures.some(({ capturedAt, through: date }, i) => !iso(capturedAt) || !isDate(date) ||
    capturedAt > asOf || i && (capturedAt <= captures[i - 1].capturedAt || date <= captures[i - 1].through))) {
    throw new Error("Use strictly ordered capture lineage within the current inspection time");
  }
  const byDate = new Map(receipts.filter(({ entry }) => ["open", "closed"].includes(entry.kind)).map((row) => [row.entry.date, row]));
  const closes = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const closed = new Set(calendar.closedDates), observations = [];
  for (let time = Date.parse(from); time <= Date.parse(through); time += DAY) {
    const stamp = new Date(time), date = stamp.toISOString().slice(0, 10);
    const receipt = byDate.get(date);
    if (![1, 2, 3, 4, 5].includes(stamp.getUTCDay()) || closed.has(date) || receipt?.entry.kind === "closed") continue;
    const open = receipt?.entry.kind === "open";
    if (open && (!isCutoff(receipt.entry.cutoffLocal) || !iso(receipt.recordedAt) || receipt.recordedAt > asOf)) {
      throw new Error("Use the verified original open receipt and its own cutoff");
    }
    const cutoffLocal = open ? receipt.entry.cutoffLocal : hypotheticalCutoff;
    const cutoff = Date.parse(date + "T" + cutoffLocal + ":00+08:00");
    const expected = checkPriorClose({ date, asOf, calendar });
    const base = { date, expectedUsClose: expected.expectedDate, cutoffLocal, cutoffBasis: open ? "open_receipt" : "illustrative_only",
      fundReceiptVerified: open, foundCapture: false, firstVerifiedCaptureAt: null };
    if (expected.status === "awaiting_prior_us_close") {
      observations.push({ ...base, status: "awaiting_prior_close" });
      continue;
    }
    const match = closes.has(expected.expectedDate) ?
      captures.find((row) => row.status === "verified_saved_inputs" && row.through >= expected.expectedDate &&
        checkPriorClose({ date, asOf: row.capturedAt, calendar, actualDate: expected.expectedDate }).status === "available") : null;
    if (!match) {
      observations.push({ ...base, status: Date.parse(asOf) < cutoff ? "awaiting_verified_capture" : "no_verified_capture" });
      continue;
    }
    const beforeCutoff = Date.parse(match.capturedAt) < cutoff;
    const beforeReceipt = open ? match.capturedAt <= receipt.recordedAt : null;
    const matchesReceipt = open ? receipt.entry.priorCloseDate === expected.expectedDate &&
      receipt.entry.priorClose === closes.get(expected.expectedDate) : null;
    observations.push({ ...base, foundCapture: true, firstVerifiedCaptureAt: match.capturedAt, beforeReceipt, matchesReceipt,
      status: matchesReceipt === false ? "open_receipt_close_unreconciled" : !beforeCutoff ? "first_verified_capture_at_or_after_cutoff" :
        open && !beforeReceipt ? "before_cutoff_but_after_open_receipt" : "before_cutoff" });
  }
  const counts = {};
  for (const { status } of observations) counts[status] = (counts[status] ?? 0) + 1;
  return { scope: "local_capture_history_only_not_source_latency_fund_availability_or_scoring",
    from, through, asOf, hypotheticalCutoff, observations, counts, authorizesChange: false };
}

module.exports = { auditCaptureCutoffTiming };
