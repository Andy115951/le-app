const { checkPriorClose } = require("./qdii-prior-close");
const { isDate } = require("./drawdown-vxn-study");
const { chooseQuote, indexOnshoreQuotes } = require("./qdii-southern-onshore-observer");
const { szseResearchWindow } = require("./szse-onshore-cutoff-receipt");

const DAY = 86_400_000, UTC_PLUS_8 = DAY / 3;
const dateOf = (epoch) => new Date(epoch).toISOString().slice(0, 10);
const weekday = (date) => [1, 2, 3, 4, 5].includes(new Date(date).getUTCDay());

function buildOnshoreCollection({ southern, archive, calendar, market, checkedMarket, rawQuotes, asOf }) {
  const now = Date.parse(asOf);
  if (!Number.isFinite(now) || new Date(now).toISOString() !== asOf || !isDate(southern.start) ||
      !isDate(calendar.calendarVerifiedThrough) || !Array.isArray(calendar.closedDates) ||
      archive.firstUnarchived || archive.archivedReceipts !== archive.receipts.length) throw new Error("Need the verified collection inputs");
  const date = dateOf(now + UTC_PLUS_8);
  const { opensAt, cutoffAt } = szseResearchWindow(date);
  const availability = new Map(archive.receipts.filter(({ entry }) => ["open", "closed"].includes(entry.kind))
    .map((receipt) => [receipt.entry.date, receipt]));
  const known = availability.get(date), isOpen = known?.entry.kind === "open", isClosed = known?.entry.kind === "closed";
  const termsCutoff = isOpen ? new Date(`${date}T${known.entry.cutoffLocal}:00+08:00`).toISOString() : null;
  const effective = termsCutoff && termsCutoff < cutoffAt ? termsCutoff : cutoffAt;
  const { byDate, states } = indexOnshoreQuotes(rawQuotes, asOf);
  const today = byDate.get(date) ?? [], eligible = today.filter(({ status, receivedAt }) =>
    status === "within_research_window" && (!termsCutoff || receivedAt < termsCutoff));
  const timelyTerms = isOpen && known.recordedAt <= cutoffAt && known.recordedAt < termsCutoff;
  const pair = timelyTerms ? chooseQuote(eligible, known.entry, known.recordedAt) : null;
  const prior = market.findLast(({ date: usDate }) => usDate < date);
  const priorCheck = checkPriorClose({ date, asOf, calendar, actualDate: prior?.date });
  const priorReconciled = Boolean(isOpen && priorCheck.status === "available" &&
    policyCloseMatches(prior, known.entry) && !checkedMarket.waitingForConfirmedCloses.some((missing) => missing < date));

  let state;
  if (date < southern.start) state = "awaiting_start";
  else if (date > calendar.calendarVerifiedThrough) state = "unverified_market_calendar";
  else if (!weekday(date) || isClosed) state = isClosed ? "verified_fund_closed" : "weekend";
  else if (pair) state = priorReconciled ? "timely_pair_awaiting_valuation" : "timely_pair_awaiting_market_reconciliation";
  else if (effective <= opensAt) state = "fund_cutoff_precedes_sampling_window";
  else if (asOf >= effective) state = "missed_sampling_window_no_backfill";
  else if (asOf < opensAt) state = "before_sampling_window";
  else if (!eligible.length && !timelyTerms) state = "need_quote_and_fund_receipt";
  else state = !eligible.length ? "need_onshore_quote" : "need_fund_open_receipt";

  const tomorrow = dateOf(Date.parse(date) + DAY);
  const canCollectToday = weekday(date) && !isClosed && !pair && asOf < effective && effective > opensAt;
  const from = date < southern.start ? southern.start : canCollectToday ? date : tomorrow;
  let candidate = null;
  for (let epoch = Date.parse(from); dateOf(epoch) <= calendar.calendarVerifiedThrough; epoch += DAY) {
    const day = dateOf(epoch);
    if (weekday(day) && availability.get(day)?.entry.kind !== "closed") { candidate = day; break; }
  }
  const window = candidate && szseResearchWindow(candidate);
  return { scope: "collection_only_no_nav_score_orders_or_channel_guarantee", state, date, asOf, sourceReceiptCounts: states,
    today: { eligibleQuotes: eligible.length, fundReceipt: isOpen ? (timelyTerms ? "timely" : "late_for_research") : isClosed ? "closed" : "missing",
      bothReceivedBy: pair ? [pair.receivedAt, known.recordedAt].sort().at(-1) : null,
      priorMarketReconciled: isOpen ? priorReconciled : null, expectedUsPriorClose: priorCheck.expectedDate,
      knownFundCutoff: termsCutoff },
    nextCandidate: candidate ? { date: candidate, opensAt: window.opensAt, latestQuoteAt: candidate === date ? effective : window.cutoffAt,
      expectedUsPriorClose: checkPriorClose({ date: candidate, asOf, calendar }).expectedDate,
      scope: "calendar_candidate_confirm_fund_open_and_actual_cutoff" } : null };
}

function policyCloseMatches(prior, entry) {
  return prior?.date === entry.priorCloseDate && prior.adjustedClose === entry.priorClose;
}

module.exports = { buildOnshoreCollection };
