const { firstReviewSignals } = require("./top-up-trend-study");
const { checkPriorClose } = require("./qdii-prior-close");
const { fill } = require("./qdii-review-gap-bounds");

const DAY = 86_400_000, HOUR = 3_600_000;
const nextDate = (date) => new Date(Date.parse(date) + DAY).toISOString().slice(0, 10);
const weekday = (date) => ![0, 6].includes(new Date(date).getUTCDay());

function buildReviewExecutionPreview({ protocol, southern, market, checkedMarket, calendar, receipts, captureHistory, asOf }) {
  if (southern.start !== protocol.start || !Number.isSafeInteger(southern.ordinaryCents) ||
      !Number.isSafeInteger(southern.budgetCents) || southern.budgetCents <= 0 ||
      protocol.tailPercent !== southern.reservePercent || protocol.knownCloseDropPercent !== 2) {
    throw new Error("Use the frozen ordinary contribution, review principal and release terms");
  }
  const local = new Date(Date.parse(asOf) + 8 * HOUR).toISOString();
  const today = local.slice(0, 10);
  const scope = "read_only_modeled_queue_not_real_orders_or_performance";
  const availability = new Map(receipts.filter(({ entry }) => entry.kind === "open" || entry.kind === "closed")
    .map((receipt) => [receipt.entry.date, receipt]));
  const signals = firstReviewSignals(market, "history").filter(({ date }) => date >= protocol.firstTriggerUsDate);
  const rows = [];
  let cursor = 0, priorIndex = -1, lastMonth = "", ordinaryPending = 0, through = null, stopped = null;
  for (let date = southern.start; date <= today; date = nextDate(date)) {
    if (!weekday(date)) continue;
    const receipt = availability.get(date);
    if (date > calendar.calendarVerifiedThrough) { stopped = { date, reason: "unverified_calendar" }; break; }
    if (!receipt?.recordedAt || receipt.recordedAt > asOf) {
      const earlierThanLatest = date === today && local.slice(11, 16) < "15:00";
      stopped = { date, reason: earlierThanLatest ? "awaiting_verified_fund_availability" : "missing_pre_cutoff_fund_receipt" };
      break;
    }
    const { entry, recordedAt } = receipt;
    if (entry.kind === "closed") { through = date; continue; }
    while (market[priorIndex + 1]?.date < date) priorIndex++;
    const prior = market[priorIndex], before = market[priorIndex - 1];
    const priorStatus = checkPriorClose({ date, asOf: recordedAt, calendar, actualDate: prior?.date });
    if (!prior || priorStatus.status !== "available" || checkedMarket.waitingForConfirmedCloses.some((missing) => missing < date) ||
        prior.date !== entry.priorCloseDate || prior.adjustedClose !== entry.priorClose) {
      stopped = { date, reason: "prior_official_close_unverified" };
      break;
    }
    const { limitCents, minOrderCents } = entry;
    if (!Number.isSafeInteger(limitCents) || limitCents < 0 || !Number.isSafeInteger(minOrderCents) || minOrderCents <= 0) {
      throw new Error("A verified open receipt needs its public gross cap and order minimum");
    }
    const month = date.slice(0, 7);
    if (month !== lastMonth) ordinaryPending += southern.ordinaryCents;
    lastMonth = month;
    const ordinary = fill(ordinaryPending, limitCents, minOrderCents);
    ordinaryPending -= ordinary;
    const headroom = limitCents - ordinary;
    const start = cursor;
    while (signals[cursor]?.date <= prior.date) cursor++;
    through = date;
    if (start === cursor) continue;
    const visible = signals.slice(start, cursor);
    const signal = visible.reduce((best, item) => item.level >= best.level ? item : best);
    const metadata = { date, episode: signal.episode, triggerDate: signal.date, level: signal.level,
      coalesced: visible.length > 1 || signal.combined, priorCloseDate: prior.date };
    const witness = captureHistory.find(({ status, capturedAt, through: capturedThrough }) =>
      status === "verified_saved_inputs" && capturedAt <= recordedAt && capturedThrough >= prior.date);
    if (!before || !witness) {
      rows.push({ ...metadata, status: !before ? "insufficient_prior_closes" : "missing_pre_cutoff_market_capture" });
      continue;
    }
    const dropPercent = (1 - prior.adjustedClose / before.adjustedClose) * 100;
    const waits = dropPercent >= protocol.knownCloseDropPercent - 1e-8;
    const immediate = southern.budgetCents - Math.floor(southern.budgetCents * protocol.tailPercent / 100);
    const earliest = fill(southern.budgetCents, headroom, minOrderCents);
    const fixedOne = fill(immediate, headroom, minOrderCents);
    const reviewDropOne = waits ? fixedOne : earliest;
    rows.push({ ...metadata, status: "verified_first_day_modeled_not_scored", waits, dropPercent,
      firstDayHeadroomCents: headroom, firstDayFillsCents: { earliest, fixedOne, reviewDropOne },
      changesVsEarliest: reviewDropOne !== earliest, changesVsFixedOne: reviewDropOne !== fixedOne });
  }
  return { scope, through, stopped, rows };
}

module.exports = { buildReviewExecutionPreview };
