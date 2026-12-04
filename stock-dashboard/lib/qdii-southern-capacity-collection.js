const { indexEvidence } = require("./qdii-southern-shadow");
const { checkPriorClose } = require("./qdii-prior-close");
const { isDate } = require("./drawdown-vxn-study");

const DAY = 86_400_000, HOUR = 3_600_000, RESEARCH_CUTOFF = "15:00";
const stamp = (n) => new Date(n).toISOString();
const weekday = (n) => ![0, 6].includes(new Date(n).getUTCDay());

function buildCapacityCollection({ protocol, southern, archive, market, captures, asOf, calendar, missingMarketCloses }) {
  const now = Date.parse(asOf);
  if (!Number.isFinite(now) || stamp(now) !== asOf || !isDate(protocol?.start) || !isDate(calendar?.calendarVerifiedThrough) ||
      !Array.isArray(archive?.receipts) || archive.firstUnarchived || archive.archivedReceipts !== archive.receipts.length ||
      !Array.isArray(market) || !Array.isArray(captures) || !Array.isArray(missingMarketCloses) ||
      !Array.isArray(calendar.closedDates)) throw new Error("Use the verified receipt, clock, market archive and calendar");
  const { states, navs } = indexEvidence(southern, archive.receipts, asOf);
  const near = new Map(archive.receipts.filter(({ entry }) => entry.kind === "open")
    .map(({ entry, recordedAt }) => [entry.date, recordedAt]));
  const local = stamp(now + 8 * HOUR), today = local.slice(0, 10), beforeUpperCutoff = local.slice(11, 16) < RESEARCH_CUTOFF;
  const start = Date.parse(protocol.start), visited = [];
  let blockingGap = null, firstAwaitingNav = null, verifiedOpenReceipts = 0, pendingNavCount = 0;
  const details = (date) => {
    const index = market.findLastIndex((row) => row.date < date);
    const last = market[index], receipt = states.get(date);
    const close = checkPriorClose({ date, asOf, calendar, actualDate: last?.date });
    const asAt = near.get(date) ?? asOf;
    const capture = captures.find(({ through, capturedAt }) => through >= close.expectedDate && capturedAt <= asAt);
    const marketReady = close.status === "available" && index >= 1 &&
      !missingMarketCloses.some((d) => d < date) && (!receipt || receipt.kind !== "open" ||
        (last.date === receipt.priorCloseDate && last.adjustedClose === receipt.priorClose)) && !!capture;
    return { date, expectedPriorUsClose: close.expectedDate, priorCloseStatus: close.status,
      marketArchiveReady: marketReady, fundReceipt: receipt?.kind ?? null, verifiedChannelCutoff: receipt?.cutoffLocal ?? null,
      navRecorded: navs.has(date) };
  };
  for (let day = start; day <= Date.parse(today); day += DAY) {
    if (!weekday(day)) continue;
    const date = stamp(day).slice(0, 10);
    if (date > calendar.calendarVerifiedThrough) break;
    const item = details(date);
    if (item.fundReceipt === "closed") continue;
    visited.push(item);
    if (!item.fundReceipt && (date < today || !beforeUpperCutoff)) {
      blockingGap ??= { date, reason: "missing_receipt_after_recording_window", canBackfill: false };
    }
    if (item.fundReceipt === "open") {
      verifiedOpenReceipts++;
      if (!item.marketArchiveReady) blockingGap ??= { date, reason: "no_verified_market_witness_at_receipt", canBackfill: false };
      if (!item.navRecorded && date < today) {
        firstAwaitingNav ??= date;
        pendingNavCount++;
      }
    }
  }
  const date = Math.max(start, Date.parse(today));
  let candidate = null;
  for (let day = date; day <= Date.parse(calendar.calendarVerifiedThrough); day += DAY) {
    const next = stamp(day).slice(0, 10);
    if (!weekday(day) || states.has(next) || (next === today && !beforeUpperCutoff)) continue;
    candidate = details(next);
    break;
  }
  const current = visited.find((row) => row.date === today) ?? null;
  const status = today < protocol.start ? "awaiting_start" :
    blockingGap ? "blocked_by_unrepairable_chronology" :
    today > calendar.calendarVerifiedThrough ? "calendar_not_verified" :
    current?.fundReceipt === "open" ? "open_receipt_on_file" :
    !current ? "no_unverified_open_today" : !current.marketArchiveReady ? "needs_market_archive" : "needs_same_day_channel_review";
  return { scope: "local_collection_only_not_a_fund_open_confirmation_or_return_score", status, today,
    start: protocol.start, blockingGap, current, nextCandidate: candidate ? {
      ...candidate, researchLatestLocalCutoff: RESEARCH_CUTOFF, calendarPlanningOnly: true,
      needsSameDayChannelCutoffAndMinimum: true, wouldLeaveEarlierGap: blockingGap !== null
    } : null,
    verifiedOpenReceipts, publishedNavStillNeeded: { count: pendingNavCount, earliest: firstAwaitingNav },
    authorizesChange: false, createsReceipt: false, scoresReturns: false };
}

module.exports = { buildCapacityCollection };
