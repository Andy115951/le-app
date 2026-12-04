const { scanDrawdown, firstReviewSignals } = require("./top-up-trend-study");
const { checkPriorClose } = require("./qdii-prior-close");
const { completedCloseThrough } = require("./top-up-forward");
const { isDate } = require("./drawdown-vxn-study");
const { buildReviewConfirmation } = require("./qdii-review-confirmation");
const { buildReviewExecutionPreview } = require("./qdii-review-execution-preview");
const { buildReviewGapBounds } = require("./qdii-review-gap-bounds");
const { nasdaqEodReconciliation } = require("./qdii-nasdaq-eod-reconciliation");

const DAY = 86_400_000;
const HOUR = 3_600_000;
const LATEST_CUTOFF = "15:00";
const shift = (date, days) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
const weekday = (date) => [1, 2, 3, 4, 5].includes(new Date(date).getUTCDay());

function shanghaiClock(time) {
  return new Date(time + 8 * HOUR).toISOString();
}

function plannedCollectionWindow(date, priorCloseDate) {
  if (!date || !priorCloseDate) return null;
  const start = Date.parse(priorCloseDate);
  // Use the frozen regular-close convention, including its New York daylight saving behavior.
  let first = 0, last = 24;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    if (completedCloseThrough(start + middle * HOUR) >= priorCloseDate) last = middle;
    else first = middle + 1;
  }
  const earliest = shanghaiClock(start + first * HOUR).replace(".000Z", "+08:00");
  return { date, priorCloseDate, earliestMarketCheckShanghai: earliest,
    protocolLatestCutoffShanghai: `${date}T${LATEST_CUTOFF}:00+08:00`,
    scope: "calendar_only_not_data_publication_or_channel_cutoff" };
}

function currentRound(market, start) {
  const latest = scanDrawdown(market, "history");
  const last = latest.at(-1);
  if (!last.episode) return null;
  const peak = market.reduce((high, row) => row.adjustedClose >= high.adjustedClose ? row : high);
  const same = latest.filter((row) => row.episode === last.episode);
  return { peakDate: peak.date, peakClose: peak.adjustedClose, firstTenPercentDate: last.episode,
    drawdownPercent: last.depth, levels: [15, 20].map((level) => {
      const hit = same.find(({ hits }) => hits.includes(level));
      return { level, atOrBelow: peak.adjustedClose * (100 - level) / 100, firstHit: hit?.date ?? null,
        status: !hit ? "not_hit" : hit.date < start ? "hit_before_observation_window" : "hit_within_observation_window" };
    }) };
}

function reviewEvidence(observations) {
  const scored = observations.filter(({ scoreStatus }) => scoreStatus === "matched");
  const changed = scored.filter(({ changedFills }) => changedFills === true);
  if (scored.some(({ changedFills, waits, episode }) => typeof changedFills !== "boolean" ||
      typeof waits !== "boolean" || !episode || changedFills && !waits)) {
    throw new Error("Matched review evidence needs original wait and fill decisions");
  }
  const episodes = (rows) => new Set(rows.map(({ episode }) => episode)).size;
  const unscoredByReason = {};
  for (const { scoreStatus } of observations) {
    if (scoreStatus !== "matched") unscoredByReason[scoreStatus] = (unscoredByReason[scoreStatus] ?? 0) + 1;
  }
  return { scoredEpisodes: episodes(scored), changedFillEpisodes: episodes(changed), scoredChangedFills: changed.length,
    scoredUnchangedFills: scored.length - changed.length,
    waitRequestedWithoutFillChange: scored.filter(({ waits, changedFills }) => waits && !changedFills).length,
    unscoredByReason, scope: "evidence_counts_only_not_independent_trials_or_promotion" };
}

function nextCollectionAction(state, expectedDate, earlierMarketGap, nextWindow) {
  if (state === "unverified_calendar") return { kind: "verify_calendar_extension" };
  if (state === "needs_prior_close_archive") return {
    kind: "verify_and_archive_prior_closes",
    neededThrough: expectedDate, earlierMarketGap, beforeOpenReceipt: true
  };
  if (state === "needs_verified_fund_availability_receipt") return {
    kind: "verify_public_fund_availability", window: nextWindow, mustConfirmRealChannelCutoff: true
  };
  if (state === "open_receipt_prior_capture_inputs_unverified" || state === "open_receipt_prior_close_not_reconciled") {
    return { kind: "inspect_original_receipt_and_capture", newCaptureCanRepairPastReceipt: false, window: nextWindow };
  }
  if (state === "open_receipt_missing_prior_capture" || state === "open_receipt_needs_252_prior_closes" ||
      state === "no_availability_receipt_before_latest_allowed_cutoff") {
    return { kind: "resume_at_next_collection_window", canBackdateReceipt: false, window: nextWindow };
  }
  return { kind: nextWindow ? "check_at_next_collection_window" : "no_verified_future_window", window: nextWindow };
}

function buildReviewCollection({ protocol, southern, forward, pullback, market, checkedMarket, calendar, receipts, captureHistory,
  nasdaqEodDates, asOf }) {
  const last = market.at(-1), now = Date.parse(asOf);
  if (!last || checkedMarket.through !== last.date || !isDate(protocol.firstTriggerUsDate) ||
      !isDate(pullback?.start) || !Array.isArray(checkedMarket.waitingForConfirmedCloses) ||
      !isDate(calendar.calendarVerifiedThrough) || !Array.isArray(calendar.closedDates) || !Array.isArray(captureHistory) ||
      !Number.isFinite(now) || new Date(now).toISOString() !== asOf) {
    throw new Error("Use verified archive, calendar and consistent local capture time");
  }
  const clock = shanghaiClock(now);
  const localDate = clock.slice(0, 10);
  const beforeLatestCutoff = clock.slice(11, 16) < LATEST_CUTOFF;
  const closed = new Set(calendar.closedDates);
  let firstEligibleUsCloseDate = null;
  for (let day = protocol.firstTriggerUsDate; day <= calendar.calendarVerifiedThrough; day = shift(day, 1)) {
    if (weekday(day) && !closed.has(day)) { firstEligibleUsCloseDate = day; break; }
  }
  const earliestShanghaiReviewObservationDate = firstEligibleUsCloseDate && shift(firstEligibleUsCloseDate, 1);
  const availability = receipts.filter(({ entry }) => entry.kind === "open" || entry.kind === "closed");
  const eod = nasdaqEodReconciliation({ receipts: availability, nasdaqEodDates, market });
  const todayEod = eod.find(({ date }) => date === localDate);
  const unresolvedEod = eod.filter(({ status }) => status !== "matched");
  const todayReceipt = availability.find(({ entry }) => entry.date === localDate);
  const open = todayReceipt?.entry.kind === "open" ? todayReceipt : null;
  const fundClosed = todayReceipt?.entry.kind === "closed";
  const priorIndex = market.findLastIndex(({ date }) => date < localDate);
  const prior = market[priorIndex];
  const priorStatus = checkPriorClose({ date: localDate, asOf, calendar, actualDate: prior?.date });
  const earlierMarketGap = checkedMarket.waitingForConfirmedCloses.find((date) => date < localDate) ?? null;
  const witnesses = (requiredDate, before) => captureHistory.filter(({ through, capturedAt }) =>
    through >= requiredDate && capturedAt <= before);
  const receiptWitnesses = open ? witnesses(open.entry.priorCloseDate, open.recordedAt) : [];
  const hasVerifiedInputs = ({ status }) => status === "verified_saved_inputs";
  const receiptWitness = receiptWitnesses.find(hasVerifiedInputs);
  const openReconciled = !!open && priorStatus.status === "available" && !earlierMarketGap &&
    prior?.date === open.entry.priorCloseDate && prior.adjustedClose === open.entry.priorClose;
  const currentWitness = priorStatus.status === "available" && witnesses(priorStatus.expectedDate, asOf).some(hasVerifiedInputs);
  const firstPending = forward.observations.find(({ scoreStatus }) => scoreStatus !== "matched") ?? null;

  let state;
  if (localDate > calendar.calendarVerifiedThrough) state = "unverified_calendar";
  else if (localDate < pullback.start) state = "before_trial_start";
  else if (!weekday(localDate)) state = "weekend_no_fund_receipt";
  else if (fundClosed) state = "verified_fund_closure";
  else if (open && !receiptWitnesses.length) state = "open_receipt_missing_prior_capture";
  else if (open && !receiptWitness) state = "open_receipt_prior_capture_inputs_unverified";
  else if (open && !openReconciled) state = "open_receipt_prior_close_not_reconciled";
  else if (open && priorIndex < 251) state = "open_receipt_needs_252_prior_closes";
  else if (open) state = "open_receipt_linked_to_prior_capture";
  else if (!beforeLatestCutoff) state = "no_availability_receipt_before_latest_allowed_cutoff";
  else if (priorStatus.status === "awaiting_prior_us_close") state = "awaiting_prior_us_close";
  else if (priorStatus.status !== "available" || earlierMarketGap || !currentWitness || priorIndex < 251) state = "needs_prior_close_archive";
  else state = "needs_verified_fund_availability_receipt";

  const knownValuations = new Set(receipts.filter(({ entry }) => entry.kind === "nav").map(({ entry }) => entry.date));
  const unpricedPastOpens = availability.filter(({ entry }) =>
    entry.kind === "open" && entry.date < localDate && !knownValuations.has(entry.date)).map(({ entry }) => entry.date).sort();
  const knownClosed = new Set(availability.filter(({ entry }) => entry.kind === "closed").map(({ entry }) => entry.date));
  const firstPossible = localDate < pullback.start ? pullback.start :
    (todayReceipt || !beforeLatestCutoff ? shift(localDate, 1) : localDate);
  let nextFundCollectionDate = null;
  for (let date = firstPossible; date <= calendar.calendarVerifiedThrough; date = shift(date, 1)) {
    if (weekday(date) && !knownClosed.has(date)) { nextFundCollectionDate = date; break; }
  }
  const nextExpectedUsPriorClose = nextFundCollectionDate
    ? checkPriorClose({ date: nextFundCollectionDate, asOf, calendar }).expectedDate : null;
  const nextWindow = plannedCollectionWindow(nextFundCollectionDate, nextExpectedUsPriorClose);
  const seenPriorCloses = availability.filter(({ entry }) => entry.kind === "open" && forward.through && entry.date <= forward.through)
    .map(({ entry }) => entry.priorCloseDate).sort();
  const lastAlignedClose = seenPriorCloses.at(-1);
  const marketOnly = firstReviewSignals(market, "history")
    .filter(({ date }) => date >= protocol.firstTriggerUsDate && (!lastAlignedClose || date > lastAlignedClose) &&
      !checkedMarket.waitingForConfirmedCloses.some((missing) => missing <= date))
    .map(({ episode, date, level }) => ({ episode, triggerDate: date, level, earliestFundDate: shift(date, 1),
      scoreStatus: "market_trigger_pending_fund_alignment" }));
  const executionPreview = buildReviewExecutionPreview({ protocol, southern, market, checkedMarket, calendar, receipts, captureHistory, asOf });
  const strictByDate = new Map(forward.observations.map((row) => [row.date, row]));
  for (const row of executionPreview.rows) {
    const strict = strictByDate.get(row.date);
    if (strict?.scoreStatus === "matched" && row.status === "verified_first_day_modeled_not_scored" &&
        (strict.episode !== row.episode || strict.triggerDate !== row.triggerDate || strict.level !== row.level ||
          strict.waits !== row.waits || strict.changedFills !== row.changesVsEarliest)) {
      throw new Error("Modeled first-day preview does not reconcile with the frozen scored review");
    }
  }

  return { scope: "read_only_research_collection_not_fund_open_status_or_orders", asOf, localDate, state,
    latestArchivedNdxClose: { date: last.date, close: last.adjustedClose },
    firstEligibleUsReviewCloseDate: firstEligibleUsCloseDate, earliestShanghaiReviewObservationDate,
    nextFundCollectionDate, nextExpectedUsPriorClose,
    nextFundCollectionWindow: nextWindow,
    nextActions: { collection: nextCollectionAction(state, priorStatus.expectedDate, earlierMarketGap, nextWindow),
      publishedNavBacklog: unpricedPastOpens.length ? { kind: "check_for_published_nav", dates: unpricedPastOpens,
        affectsValuationOnly: true } : null,
      ...(unresolvedEod.length ? { nasdaqEodReconciliation: { kind: "reconcile_retained_nasdaq_eod_without_backfill",
        items: unresolvedEod, createsEarlierFredWitness: false } } : {}) },
    earliestDateIsCalendarOnly: true, currentRound: currentRound(market, protocol.firstTriggerUsDate),
    marketCaptures: { checked: captureHistory.length, verified: captureHistory.filter(hasVerifiedInputs).length },
    today: { expectedUsPriorClose: priorStatus.expectedDate, priorArchiveStatus: priorStatus.status,
      earlierMarketGap, enoughArchivedLookback: priorIndex >= 251,
      fundAvailability: open ? "verified_open_receipt" : fundClosed ? "verified_closed_receipt" : "unknown",
      openReceiptHasHistoricalCapture: open ? Boolean(receiptWitness) : null,
      openReceiptHasJournalCapture: open ? receiptWitnesses.length > 0 : null,
      openReceiptMatchesLatestPrior: open ? openReconciled : null, recordedCutoffLocal: open?.entry.cutoffLocal ?? null,
      ...(todayEod ? { nasdaqEod: { sourceVerified: true, fredStatus: todayEod.status } } : {}) },
    publishedNavStillNeeded: { count: unpricedPastOpens.length, earliestOpenDate: unpricedPastOpens[0] ?? null },
    review: { status: forward.status, observedReviews: forward.observedReviews, scoredReviews: forward.scoredReviews,
      firstMissing: forward.firstMissing, firstPendingReview: firstPending && { date: firstPending.date, status: firstPending.scoreStatus } },
    reviewEvidence: reviewEvidence(forward.observations),
    reviewExecutionPreview: executionPreview,
    reviewExecutionAfterGap: buildReviewGapBounds({ firstGap: executionPreview.stopped, protocol, southern,
      market, checkedMarket, calendar, receipts, captureHistory, asOf }),
    reviewConfirmation: buildReviewConfirmation(forward.observations, marketOnly),
    pullback: { status: pullback.status, cutoffVerifiedDealingDays: pullback.cutoffVerifiedDealingDays,
      firstMissing: pullback.firstMissing } };
}

module.exports = { buildReviewCollection };
