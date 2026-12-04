const HOUR = 3_600_000;
const EXPECTED = Object.freeze({
  fund: "read_only_research_collection_not_fund_open_status_or_orders",
  shallow: "exploratory_forward_shadow_shared_southern_sources_no_orders_no_automatic_adoption",
  shallowAlert: "prospective_funded_at_shallow_alert_diagnostic_no_adoption",
  five: "read_only_collection_check_not_evidence_or_authorization",
  primary: "read_only_observation",
  source: "read_only_historical_input_readiness_not_cutoff_evidence",
  fred: "public_fred_files_probe_not_archival_evidence",
  rights: "operator_confirmation_only_not_legal_verification"
});
const dayInShanghai = (time) => new Date(time + 8 * HOUR).toISOString().slice(0, 10);
const dateOrNull = (date) => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
const countOrNull = (n) => Number.isSafeInteger(n) && n >= 0 ? n : null;
const gapOrNull = (gap) => gap?.date ? { date: dateOrNull(gap.date), reason: gap.reason ?? null } : null;
const NOMINEE = "candidate_for_independent_validation";
const CHANNEL_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const SHALLOW_ALERT_STATES = new Set(["awaiting_start", "source_archive_incomplete", "evidence_prefix_incomplete",
  "awaiting_new_shallow_alert", "has_matched_diagnostics", "awaiting_matched_settlement"]);
const VOLATILITY_SERIES = ["VXNCLS", "VIXCLS"];
const FUND_PRIMARY_COHORTS = {
  "160213": ["cathay"], "021000": ["southern", "southernPostDrop", "southernNormalized", "southernPullback"]
};

function summarizeFredProbe(probe, five) {
  if (!probe) return { status: "verification_unavailable", countsAsCutoffEvidence: false };
  const required = dateOrNull(five?.expectedBufferedDay);
  if (!required || probe.date !== five.date || probe.expectedBufferedDay !== required ||
      (probe.requestedThrough !== undefined && probe.requestedThrough !== required)) {
    return { status: "source_window_unmatched", countsAsCutoffEvidence: false };
  }
  const feeds = Object.fromEntries(VOLATILITY_SERIES.map((series) => {
    const feed = probe.feeds?.[series];
    const latest = dateOrNull(feed?.latestDay);
    const coverage = feed?.status !== "csv_checked" || (latest === null && feed.latestDay !== null) || latest > required ? "unverified" :
      latest === required ? "contains_buffered_session" : "buffered_session_missing";
    return [series, { coverage, latestDay: latest, status: feed?.status ?? null }];
  }));
  const bothFeedsHaveRequiredDate = VOLATILITY_SERIES.every((series) => feeds[series].coverage === "contains_buffered_session");
  return { status: probe.status, requiredBufferedSession: required, feeds, bothFeedsHaveRequiredDate,
    missingBufferedSession: VOLATILITY_SERIES.filter((series) => feeds[series].coverage === "buffered_session_missing"),
    unverifiedFeeds: VOLATILITY_SERIES.filter((series) => feeds[series].coverage === "unverified"),
    countsAsCutoffEvidence: false, verifiesResearchRights: false };
}

function crossedBoundary(report, stamps, now) {
  const reportedAt = Date.parse(report?.asOf);
  return stamps.some((stamp) => {
    const boundary = Date.parse(stamp);
    return reportedAt < boundary && boundary <= now;
  });
}

function channelBoundary(day, cutoff) {
  return CHANNEL_TIME.test(cutoff) ? `${day}T${cutoff}:00+08:00` : null;
}

function summarizeCandidateClose(candidate, market, alignment, now) {
  const result = { status: "verification_unavailable", expectedDate: candidate?.expectedUsCloseDate ?? null,
    archivedThrough: dateOrNull(market?.capturedThrough), createsEvidence: false, confirmsFundAvailability: false };
  if (alignment !== "reports_current" || !candidate?.date || !result.expectedDate || !result.archivedThrough) return result;
  const scheduled = Date.parse(candidate.scheduledUsCloseShanghai), cutoff = Date.parse(candidate.protocolLatestCutoffShanghai);
  const missing = market.waitingForConfirmedCloses;
  if (!Number.isFinite(scheduled) || !Number.isFinite(cutoff) || scheduled >= cutoff ||
      candidate.protocolLatestCutoffShanghai !== channelBoundary(candidate.date, "15:00") ||
      !Array.isArray(missing) || !missing.every(dateOrNull)) return result;
  const earlierGap = missing.filter((date) => date < result.expectedDate).toSorted()[0] ?? null;
  const covered = result.archivedThrough >= result.expectedDate && !earlierGap && !missing.includes(result.expectedDate);
  return { ...result, status: now < scheduled ? "awaiting_prior_us_close" :
    earlierGap ? "earlier_market_gap" : covered ? "verified_prior_close_archived" : "awaiting_verified_archive",
    earlierGap, protocolLatestCutoffElapsed: now >= cutoff };
}

function fundWindowBoundaryPassed(fund, localDay, now) {
  const window = fund?.nextFundCollectionWindow;
  const stamps = window?.date === localDay ? [window.earliestMarketCheckShanghai, window.protocolLatestCutoffShanghai] : [];
  if (fund?.today?.fundAvailability === "verified_open_receipt") {
    stamps.push(channelBoundary(localDay, fund.today.recordedCutoffLocal));
  }
  return crossedBoundary(fund, stamps, now);
}

function summarizeShallowAlert(report, parentStart) {
  if (!report || !parentStart || report.start !== parentStart || report.authorizesChange !== false ||
      !SHALLOW_ALERT_STATES.has(report.status) || !/^[0-9a-f]{64}$/.test(report.protocolSha256) ||
      [report.verifiedDealingDays, report.observedNewAlerts, report.scoredWindows].some((n) => countOrNull(n) === null) ||
      report.scoredWindows > report.observedNewAlerts) return { status: "verification_unavailable",
    verifiedDealingDays: null, observedNewAlerts: null, scoredWindows: null };
  return { status: report.status, registeredFirstUsClose: report.start,
    verifiedDealingDays: report.verifiedDealingDays, observedNewAlerts: report.observedNewAlerts,
    scoredWindows: report.scoredWindows, firstGap: gapOrNull(report.firstGap) };
}

export function summarizePrimaryEvidence(report, localDay) {
  const gate = report?.evidenceGate;
  if (report?.version !== "top-up-forward-readiness-v1" || report.market?.inputSource !== "verified_local_archive" ||
      gate?.scope !== "verified_forward_evidence_only_no_orders" || gate.productionChangeAuthorized !== false ||
      gate.baseline !== "earliest_eligible_extra_execution" || gate.independentValidation !== "not_assessed" ||
      !Number.isFinite(gate.thresholdPercent) || gate.thresholdPercent <= 0 ||
      !Array.isArray(gate.cohorts) || !gate.cohorts.length || !Array.isArray(gate.nominees)) return null;

  const states = {}, names = new Set(), nominated = new Set(), cohorts = [];
  for (const row of gate.cohorts) {
    const { key, sampleStart, primaryMonths, fundedMonths, primaryMark, candidates } = row;
    if (typeof key !== "string" || !key || names.has(key) || !(primaryMonths > 0) || !Number.isSafeInteger(primaryMonths) ||
        countOrNull(fundedMonths) === null || !Array.isArray(candidates) || !candidates.length) return null;
    names.add(key);
    const localNames = new Set();
    for (const { candidate, state } of candidates) {
      if (typeof candidate !== "string" || !candidate || localNames.has(candidate) || ![
        "awaiting_mature_window", "source_verification_pending", "unmatched_principal", "invalid_primary_mark",
        "did_not_clear_screen", NOMINEE
      ].includes(state)) return null;
      localNames.add(candidate);
      if ((state === NOMINEE || state === "did_not_clear_screen") && (fundedMonths !== primaryMonths || !dateOrNull(primaryMark))) return null;
      if (state === NOMINEE) nominated.add(key + ":" + candidate);
      states[state] = (states[state] ?? 0) + 1;
    }
    const start = dateOrNull(sampleStart);
    const first = start && new Date(start + "T00:00:00.000Z");
    let earliestFinalFundingMonth = null;
    if (first && Number.isFinite(first.getTime()) && first.toISOString().slice(0, 10) === start) {
      earliestFinalFundingMonth = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + primaryMonths - 1, 1))
        .toISOString().slice(0, 7);
    }
    cohorts.push({ key, start, primaryMonths, fundedMonths, primaryMark: dateOrNull(primaryMark), earliestFinalFundingMonth });
  }
  const nominations = new Set(gate.nominees.map(({ cohort, candidate }) => cohort + ":" + candidate));
  if (nominations.size !== gate.nominees.length || nominations.size !== nominated.size ||
      [...nominations].some((key) => !nominated.has(key)) ||
      gate.state !== (nominations.size ? "independent_validation_required" : "keep_benchmark")) return null;
  const incomplete = states.source_verification_pending || states.unmatched_principal || states.invalid_primary_mark;
  return { stage: nominations.size ? "independent_validation_required" :
    cohorts.every(({ start, fundedMonths }) => start && start > localDay && fundedMonths === 0) ? "before_starts" :
      incomplete ? "evidence_checks_pending" : states.awaiting_mature_window ? "awaiting_mature_evidence" : "no_qualifying_evidence",
    state: gate.state, thresholdPercent: gate.thresholdPercent, cohortStarts: [...new Set(cohorts.map(({ start }) => start).filter(Boolean))].sort(),
    cohortCount: cohorts.length, candidateCount: Object.values(states).reduce((sum, n) => sum + n, 0),
    candidatesByState: states, nomineesForIndependentValidation: nominations.size,
    sharedUnderlying: gate.sharedUnderlying, cohorts, authorizesChange: false };
}

function summarizeFundContinuity(report, cohorts, localDay, now, sameDayMarketBoundary) {
  const qdii = report?.qdii;
  if (!Array.isArray(qdii)) return { status: "verification_unavailable", funds: [], blockedPrimaryCohorts: [] };
  const funds = Object.entries(FUND_PRIMARY_COHORTS).map(([shareCode, keys]) => {
    const matching = qdii.filter((row) => row?.shareCode === shareCode);
    const group = cohorts.filter(({ key }) => keys.includes(key));
    const row = matching[0];
    if (matching.length !== 1 || !dateOrNull(row.start) || !group.length || group.some(({ start }) => start !== row.start)) {
      return { shareCode, status: "verification_unavailable", blockedPrimaryCohorts: [] };
    }
    const firstPast = dateOrNull(row.firstPastAvailabilityGap);
    const sourceNeedsInspection = row.todayAction === "archive_prefix_unverified" || Boolean(row.archive?.firstUnarchived);
    // The separate past-gap check still sees missed receipts behind an earlier unpublished NAV.
    const pastGap = sourceNeedsInspection ? null : firstPast && firstPast >= row.start && firstPast < localDay ? firstPast :
      row.todayAction === "pre_cutoff_evidence_window_elapsed" && localDay >= row.start ? localDay : null;
    const sourceGap = gapOrNull(row.archive?.firstUnarchived);
    const navDates = Array.isArray(row.pendingPublishedNav) ?
      [...new Set(row.pendingPublishedNav.map(dateOrNull).filter((date) => date && date < localDay))].sort() : null;
    const chain = row.collectionChain;
    const cutoff = chain?.confirmedChannelCutoffLocal ?? chain?.protocolLatestCutoffLocal;
    const activity = localDay >= row.start && chain?.status !== "weekend" && chain?.status !== "verified_closed";
    const cutoffCrossed = activity && crossedBoundary(report, [channelBoundary(localDay, cutoff)], now);
    const closeCrossed = activity && chain?.status === "awaiting_prior_us_close" &&
      crossedBoundary(report, [sameDayMarketBoundary], now);
    const collection = chain ? {
      ...chain,
      ...(cutoffCrossed ? { status: "recheck_after_cutoff_boundary", channelCutoffElapsed: null } :
        closeCrossed ? { status: "recheck_after_market_close_boundary" } : {})
    } : { status: "verification_unavailable", createsScore: false, canBackdateOpening: false };
    return { shareCode,
      status: sourceNeedsInspection ? "inspect_original_receipt_and_sources" :
        pastGap ? "pre_cutoff_fund_evidence_missing" : navDates?.length ? "published_nav_pending" :
          row.todayAction === "awaiting_start" ? "awaiting_start" : "no_past_availability_gap_reported",
      firstNonBackfillableAvailabilityDate: pastGap, sourceGap,
      collection,
      firstValuationGap: gapOrNull(row.firstMissingForValuation),
      pendingPublishedNav: navDates === null ? null : { count: navDates.length, earliestDate: navDates[0] ?? null },
      blockedPrimaryCohorts: pastGap ? group.filter(({ start, primaryMark }) =>
        pastGap >= start && (!primaryMark || pastGap <= primaryMark)).map(({ key }) => key) : [] };
  });
  const blockedPrimaryCohorts = funds.flatMap((fund) => fund.blockedPrimaryCohorts);
  return { status: funds.some(({ status }) => status === "verification_unavailable") ? "verification_incomplete" :
    "reported_separately_from_frozen_scoring", funds, blockedPrimaryCohorts,
    canBackdateAvailability: false, altersFrozenWindow: false };
}

function summarizeNominationSourceAudit(report, primary) {
  const audit = report?.nominationSourceAudit;
  if (!primary || audit?.scope !== "read_only_nomination_source_audit_not_independent_validation" ||
      audit.authorizesChange !== false || audit.createsScore !== false || !Array.isArray(audit.nominees) ||
      audit.nominees.length !== primary.nomineesForIndependentValidation) {
    return { state: "verification_unavailable", authorizesChange: false, createsScore: false };
  }
  const keys = new Set(report.evidenceGate.nominees.map(({ cohort, candidate }) => `${cohort}:${candidate}`));
  for (const { cohort, candidate, start, mark } of audit.nominees) {
    const row = primary.cohorts.find(({ key }) => key === cohort);
    if (!keys.delete(`${cohort}:${candidate}`) || !row || row.start !== start || row.primaryMark !== mark) {
      return { state: "verification_unavailable", authorizesChange: false, createsScore: false };
    }
  }
  return audit;
}

export function summarizeForwardWindow(reports, now = Date.now()) {
  const localDay = dayInShanghai(now), unavailableChecks = [], unavailableDiagnostics = [];
  const read = (key, optional = false, failures = unavailableChecks) => {
    const report = reports[key];
    if (report === undefined && optional) return null;
    const time = Date.parse(report?.asOf);
    if (report?.scope !== EXPECTED[key] || (key !== "rights" &&
      (!Number.isFinite(time) || time > now || now - time > 120_000 || dayInShanghai(time) !== localDay))) {
      failures.push(key);
      return null;
    }
    return report;
  };
  let fund = read("fund");
  const plannedWindow = fund?.nextFundCollectionWindow;
  const sameDayMarketBoundary = plannedWindow?.date === localDay ? plannedWindow.earliestMarketCheckShanghai : null;
  const fundWindowChanged = fundWindowBoundaryPassed(fund, localDay, now);
  if (fundWindowChanged) {
    unavailableChecks.push("fund");
    fund = null;
  }
  const shallow = read("shallow"), source = read("source", true), rights = read("rights", true);
  let five = read("five");
  const fiveCutoffCrossed = five?.date === localDay &&
    crossedBoundary(five, [channelBoundary(localDay, five.archivedChannelCutoffLocal)], now);
  if (fiveCutoffCrossed) {
    unavailableChecks.push("five");
    five = null;
  }
  const shallowAlertReport = read("shallowAlert", true, unavailableDiagnostics);
  const fred = read("fred", true);
  const primaryReport = read("primary");
  const primary = primaryReport ? summarizePrimaryEvidence(primaryReport, localDay) : null;
  if (primaryReport && !primary) unavailableChecks.push("primary");
  const sourceCoverage = primary && primaryReport.observedFundSourceCoverage;
  const continuity = summarizeFundContinuity(primary ? primaryReport : null, primary?.cohorts ?? [], localDay, now, sameDayMarketBoundary);
  const window = fund?.nextFundCollectionWindow;
  const strictReviewStart = dateOrNull(fund?.firstEligibleUsReviewCloseDate);
  const shallowAlert = summarizeShallowAlert(shallowAlertReport, dateOrNull(shallow?.start));
  if (shallowAlertReport && shallowAlert.status === "verification_unavailable") unavailableDiagnostics.push("shallowAlert");
  const nextUsClose = dateOrNull(window?.priorCloseDate);
  const nextCandidate = window ? {
    date: dateOrNull(window.date), expectedUsCloseDate: nextUsClose,
    scheduledUsCloseShanghai: window.earliestMarketCheckShanghai,
    protocolLatestCutoffShanghai: window.protocolLatestCutoffShanghai, confirmsFundIsOpen: false,
    priorCloseIsWithinStrictReviewPeriod: strictReviewStart && nextUsClose ? nextUsClose >= strictReviewStart : null
  } : null;

  const archivedNdxThrough = dateOrNull(fund?.latestArchivedNdxClose?.date);
  let alignment = "reports_current";
  if (!five || !fund || !shallow || !primary) alignment = "incomplete_verification";
  else if (!archivedNdxThrough || five.verifiedMarketThrough !== archivedNdxThrough ||
    primaryReport.market.capturedThrough !== archivedNdxThrough) alignment = "market_archive_mismatch";
  else if (fund.state === "before_trial_start" && (!nextCandidate || five.date !== nextCandidate.date ||
    five.expectedNdxCloseDate !== nextCandidate.expectedUsCloseDate || shallow.start !== nextCandidate.date)) {
    alignment = "candidate_window_mismatch";
  }
  const sourceStatus = source && five && source.date === five.date && source.expectedBufferedDay === five.expectedBufferedDay ?
    source.status : source ? "source_window_unmatched" : reports.source === undefined ? "not_checked" : "verification_unavailable";
  const rightsStatus = rights?.status ?? (reports.rights === undefined ? "not_checked" : "verification_unavailable");
  const fredProbe = reports.fred !== undefined ? summarizeFredProbe(fred, five) : null;
  if (fredProbe?.status === "source_window_unmatched") unavailableChecks.push("fred");
  return {
    scope: "read_only_forward_window_status_not_evidence_or_investment_signal",
    asOf: new Date(now).toISOString(), localDay, alignment, nextCandidate, unavailableChecks, unavailableDiagnostics,
    candidateClose: summarizeCandidateClose(nextCandidate, primaryReport?.market, alignment, now),
    common: { readiness: fund?.state ?? "verification_unavailable",
      archivedNdxThrough,
      nextCheck: fund?.nextActions?.collection?.kind ?? null,
      todayFundAvailability: fund?.today?.fundAvailability ?? "verification_unavailable",
      todayVerifiedChannelCutoffLocal: fund?.today?.recordedCutoffLocal ?? null,
      todayNavBacklog: countOrNull(fund?.publishedNavStillNeeded?.count),
      priorCloseArchiveStatus: fund?.today?.priorArchiveStatus ?? null,
      earlierMarketGap: dateOrNull(fund?.today?.earlierMarketGap),
      openingReceiptPriorCaptureVerified: fund?.today?.openReceiptHasHistoricalCapture ?? null,
      openingReceiptCloseReconciled: fund?.today?.openReceiptMatchesLatestPrior ?? null,
      ...(fundWindowChanged ? { recheckReason: "collection_clock_boundary_passed" } : {}) },
    primaryScreen: primary ?? { stage: "verification_unavailable", authorizesChange: false },
    nominationSourceAudit: summarizeNominationSourceAudit(primaryReport, primary),
    observedFundSourceCoverage: sourceCoverage?.scope === "read_only_observed_fund_source_coverage_not_forward_scores" &&
      sourceCoverage.createsScore === false && sourceCoverage.authorizesChange === false ? sourceCoverage : {
        status: "verification_unavailable", createsScore: false, authorizesChange: false },
    fundContinuity: continuity,
    strictReview: { status: fund?.review?.status ?? "verification_unavailable", firstEligibleUsClose: strictReviewStart,
      earliestShanghaiObservation: dateOrNull(fund?.earliestShanghaiReviewObservationDate),
      observedReviews: countOrNull(fund?.review?.observedReviews), scoredReviews: countOrNull(fund?.review?.scoredReviews),
      firstMissing: gapOrNull(fund?.review?.firstMissing) },
    pullback: { status: fund?.pullback?.status ?? "verification_unavailable",
      cutoffVerifiedDealingDays: countOrNull(fund?.pullback?.cutoffVerifiedDealingDays),
      firstMissing: gapOrNull(fund?.pullback?.firstMissing) },
    shallowOne: { status: shallow?.status ?? "verification_unavailable", needsVolatilityPair: false,
      verifiedDealingDays: countOrNull(shallow?.verifiedDealingDays), firstMissing: gapOrNull(shallow?.firstMissing) },
    shallowAlert: { ...shallowAlert, needsVolatilityPair: false, countsInPrimaryScreen: false, authorizesChange: false },
    fiveDay: { status: five?.status ?? "verification_unavailable", date: dateOrNull(five?.date),
      expectedBufferedDay: dateOrNull(five?.expectedBufferedDay), needsPairAtEntryForBothVariants: true,
      needsPairAtEachReachedRecheckForBothVariants: true,
      archivedPairCoverage: five?.existingPair?.eligible === true ? "verified" : "not_verified_by_this_check",
      ...(fiveCutoffCrossed ? { recheckReason: "archived_channel_cutoff_crossed" } : {}),
      sourceStatus, rightsStatus, ...(fredProbe ? { fredProbe } : {}),
      scoredSchedules: countOrNull(five?.scoredSchedules),
      frozenScoringFilesVerified: countOrNull(five?.verifiedScoringFiles), firstOpeningGap: gapOrNull(five?.firstOpeningGap) },
    writesEvidence: false, authorizesChange: false
  };
}
