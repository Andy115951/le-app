import test from "node:test";
import assert from "node:assert/strict";
import { summarizeForwardWindow } from "../lib/top-up-forward-window.mjs";

const asOf = "2030-12-01T10:31:00.000Z", now = Date.parse(asOf) + 1000;
const make = () => ({
  fund: { asOf, scope: "read_only_research_collection_not_fund_open_status_or_orders", state: "before_trial_start",
    latestArchivedNdxClose: { date: "2030-11-29", close: 100 },
    firstEligibleUsReviewCloseDate: "2030-12-02", earliestShanghaiReviewObservationDate: "2030-12-03",
    review: { status: "awaiting_start", observedReviews: 0, scoredReviews: 0 },
    pullback: { status: "awaiting_start", cutoffVerifiedDealingDays: 0 },
    today: { fundAvailability: "unknown", recordedCutoffLocal: null },
    nextFundCollectionWindow: { date: "2030-12-02", priorCloseDate: "2030-11-29",
      earliestMarketCheckShanghai: "2030-11-30T05:00:00+08:00", protocolLatestCutoffShanghai: "2030-12-02T15:00:00+08:00" } },
  shallow: { asOf, scope: "exploratory_forward_shadow_shared_southern_sources_no_orders_no_automatic_adoption",
    start: "2030-12-02", status: "awaiting_start", verifiedDealingDays: 0 },
  five: { asOf, scope: "read_only_collection_check_not_evidence_or_authorization", date: "2030-12-02",
    expectedNdxCloseDate: "2030-11-29", verifiedMarketThrough: "2030-11-29", expectedBufferedDay: "2030-11-28",
    status: "awaiting_start", scoredSchedules: 0, verifiedScoringFiles: 12 },
  primary: { asOf, scope: "read_only_observation", version: "top-up-forward-readiness-v1",
    market: { inputSource: "verified_local_archive", capturedThrough: "2030-11-29", waitingForConfirmedCloses: [] },
    evidenceGate: { scope: "verified_forward_evidence_only_no_orders", productionChangeAuthorized: false, independentValidation: "not_assessed",
      baseline: "earliest_eligible_extra_execution", thresholdPercent: 0.5, sharedUnderlying: "NDX", state: "keep_benchmark",
      cohorts: [{ key: "c1", primaryMonths: 60, fundedMonths: 0, sampleStart: "2030-12-02", primaryMark: null,
        candidates: [{ candidate: "a", state: "awaiting_mature_window" }] }], nominees: [] } }
});

test("A calendar estimate is not a fund receipt and the two frozen studies need different inputs", () => {
  const out = summarizeForwardWindow(make(), now);
  assert.equal(out.alignment, "reports_current");
  assert.equal(out.nextCandidate.confirmsFundIsOpen, false);
  assert.equal(out.nextCandidate.priorCloseIsWithinStrictReviewPeriod, false);
  assert.equal(out.strictReview.firstEligibleUsClose, "2030-12-02");
  assert.equal(out.strictReview.earliestShanghaiObservation, "2030-12-03");
  assert.equal(out.common.todayVerifiedChannelCutoffLocal, null);
  assert.equal(out.shallowOne.needsVolatilityPair, false);
  assert.equal(out.fiveDay.needsPairAtEntryForBothVariants, true);
  assert.equal(out.fiveDay.needsPairAtEachReachedRecheckForBothVariants, true);
  assert.equal(out.fiveDay.archivedPairCoverage, "not_verified_by_this_check");
  assert.equal(out.fiveDay.rightsStatus, "not_checked");
  assert.equal(out.primaryScreen.stage, "before_starts");
  assert.equal(out.primaryScreen.cohorts[0].earliestFinalFundingMonth, "2035-11");
  assert.equal(out.authorizesChange, false);
  assert.equal(out.writesEvidence, false);
  assert.equal("close" in out.common, false);
});

test("A verified fund opening is not a proof of prior archival coverage or a scored review", () => {
  const input = make();
  input.fund.state = "open_receipt_missing_prior_capture";
  input.fund.today = { fundAvailability: "verified_open_receipt", recordedCutoffLocal: "14:00",
    priorArchiveStatus: "available", openReceiptHasHistoricalCapture: false, openReceiptMatchesLatestPrior: true };
  input.fund.pullback = { status: "incomplete_cutoff_evidence", cutoffVerifiedDealingDays: 0,
    firstMissing: { date: "2030-12-01", reason: "missing_pre_cutoff_market_capture" } };
  input.fund.review = { status: "collecting", observedReviews: 1, scoredReviews: 0 };
  const out = summarizeForwardWindow(input, now);
  assert.equal(out.common.todayFundAvailability, "verified_open_receipt");
  assert.equal(out.common.openingReceiptCloseReconciled, true);
  assert.equal(out.common.openingReceiptPriorCaptureVerified, false);
  assert.equal(out.strictReview.scoredReviews, 0);
  assert.deepEqual(out.pullback.firstMissing, { date: "2030-12-01", reason: "missing_pre_cutoff_market_capture" });
});

test("A same-day fund report must be rechecked if collection crosses a clock boundary", () => {
  for (const [before, boundary] of [["04:59:59", "05:00:00"], ["14:59:59", "15:00:00"]]) {
    const input = make(), day = "2030-12-02", window = input.fund.nextFundCollectionWindow;
    for (const key of ["fund", "shallow", "five", "primary"]) input[key].asOf = new Date(day + "T" + before + "+08:00").toISOString();
    window.earliestMarketCheckShanghai = day + "T05:00:00+08:00";
    assert.equal(summarizeForwardWindow(input, Date.parse(input.fund.asOf)).alignment, "reports_current");
    const result = summarizeForwardWindow(input, Date.parse(day + "T" + boundary + "+08:00"));
    assert.equal(result.alignment, "incomplete_verification");
    assert.deepEqual(result.unavailableChecks, ["fund"]);
    assert.equal(result.common.recheckReason, "collection_clock_boundary_passed");
    assert.equal(result.nextCandidate, null);
    assert.equal(result.pullback.cutoffVerifiedDealingDays, null);
  }
});

test("Candidate market status separates the close clock, missing archive, earlier gap and verified source", () => {
  const input = make(), day = "2030-12-02", expected = "2030-11-29";
  const at = (hhmmss) => {
    const t = Date.parse(day + "T" + hhmmss + "+08:00");
    for (const report of Object.values(input)) report.asOf = new Date(t).toISOString();
    return summarizeForwardWindow(input, t).candidateClose;
  };
  input.fund.nextFundCollectionWindow.earliestMarketCheckShanghai = day + "T05:00:00+08:00";
  input.primary.market.capturedThrough = input.five.verifiedMarketThrough = input.fund.latestArchivedNdxClose.date = "2030-11-27";
  input.primary.market.waitingForConfirmedCloses = [expected];
  assert.equal(at("04:59:59").status, "awaiting_prior_us_close");
  assert.equal(at("05:00:00").status, "awaiting_verified_archive");
  input.primary.market.waitingForConfirmedCloses.unshift("2030-11-28");
  assert.equal(at("05:00:01").status, "earlier_market_gap");
  assert.equal(at("05:00:01").earlierGap, "2030-11-28");
  input.primary.market.waitingForConfirmedCloses = [];
  input.primary.market.capturedThrough = input.five.verifiedMarketThrough = input.fund.latestArchivedNdxClose.date = expected;
  assert.deepEqual(at("05:00:01"), { status: "verified_prior_close_archived", expectedDate: expected, archivedThrough: expected,
    createsEvidence: false, confirmsFundAvailability: false, earlierGap: null, protocolLatestCutoffElapsed: false });
  input.five.verifiedMarketThrough = "2030-11-28";
  assert.equal(at("05:00:01").status, "verification_unavailable");
});

test("Crossing the archived channel cutoff invalidates today's fund and five-day checks before 15:00", () => {
  const input = make(), day = "2030-12-01";
  const before = Date.parse(day + "T13:29:59+08:00"), boundary = before + 1000;
  for (const report of Object.values(input)) report.asOf = new Date(before).toISOString();
  input.fund.state = "open_receipt_linked_to_prior_capture";
  input.fund.today = { fundAvailability: "verified_open_receipt", recordedCutoffLocal: "13:30" };
  input.five.date = day;
  input.five.archivedChannelCutoffLocal = "13:30";
  assert.equal(summarizeForwardWindow(input, before).alignment, "reports_current");
  const result = summarizeForwardWindow(input, boundary);
  assert.deepEqual(result.unavailableChecks, ["fund", "five"]);
  assert.equal(result.alignment, "incomplete_verification");
  assert.equal(result.common.recheckReason, "collection_clock_boundary_passed");
  assert.equal(result.fiveDay.recheckReason, "archived_channel_cutoff_crossed");
  assert.equal(result.common.todayVerifiedChannelCutoffLocal, null);
  for (const report of Object.values(input)) report.asOf = new Date(boundary).toISOString();
  assert.equal(summarizeForwardWindow(input, boundary).alignment, "reports_current");
});

test("The first-alert diagnostic validates fresh counts without affecting the primary screen", () => {
  const input = make();
  input.shallowAlert = { asOf, scope: "prospective_funded_at_shallow_alert_diagnostic_no_adoption", start: input.shallow.start,
    status: "awaiting_start", verifiedDealingDays: 0, observedNewAlerts: 0, scoredWindows: 0,
    authorizesChange: false, protocolSha256: "1".repeat(64) };
  const out = summarizeForwardWindow(input, now);
  assert.equal(out.alignment, "reports_current");
  assert.equal(out.shallowAlert.status, "awaiting_start");
  assert.equal(out.shallowAlert.observedNewAlerts, 0);
  assert.equal(out.shallowAlert.countsInPrimaryScreen, false);
  assert.equal(out.shallowAlert.needsVolatilityPair, false);
  for (const override of [{ start: "2030-12-03" }, { asOf: new Date(now - 121_000).toISOString() },
    { protocolSha256: "unverified" }, { authorizesChange: true }, { scoredWindows: 1 }]) {
    const fresh = summarizeForwardWindow({ ...input, shallowAlert: { ...input.shallowAlert, ...override } }, now);
    assert.deepEqual(fresh.unavailableDiagnostics, ["shallowAlert"]);
    assert.deepEqual(fresh.unavailableChecks, []);
    assert.equal(fresh.alignment, "reports_current");
    assert.equal(fresh.shallowAlert.status, "verification_unavailable");
    assert.equal(fresh.shallowAlert.scoredWindows, null);
    assert.deepEqual(fresh.primaryScreen, out.primaryScreen);
  }
});

test("A nominee is a request for independent validation, not production authorization", () => {
  const inputs = make(), gate = inputs.primary.evidenceGate, [cohort] = gate.cohorts;
  cohort.sampleStart = "2020-01-01";
  cohort.fundedMonths = 60;
  cohort.primaryMark = "2025-01-31";
  cohort.candidates[0].state = "candidate_for_independent_validation";
  gate.nominees = [{ cohort: "c1", candidate: "a" }];
  gate.state = "independent_validation_required";
  const nominationAudit = inputs.primary.nominationSourceAudit = {
    scope: "read_only_nomination_source_audit_not_independent_validation", state: "review_required",
    nominees: [{ cohort: "c1", candidate: "a", start: cohort.sampleStart, mark: cohort.primaryMark, status: "source_gap" }],
    authorizesChange: false, createsScore: false };
  const result = summarizeForwardWindow(inputs, now);
  assert.equal(result.primaryScreen.stage, "independent_validation_required");
  assert.equal(result.primaryScreen.nomineesForIndependentValidation, 1);
  assert.equal(result.primaryScreen.authorizesChange, false);
  assert.deepEqual(result.nominationSourceAudit, nominationAudit);
  nominationAudit.nominees[0].mark = "2025-02-01";
  assert.equal(summarizeForwardWindow(inputs, now).nominationSourceAudit.state, "verification_unavailable");
  gate.nominees[0].candidate = "missing";
  assert.equal(summarizeForwardWindow(inputs, now).primaryScreen.stage, "verification_unavailable");
  gate.nominees[0].candidate = "a";
  gate.productionChangeAuthorized = true;
  assert.equal(summarizeForwardWindow(inputs, now).primaryScreen.stage, "verification_unavailable");
});

test("An interim or incomplete screen is not a fully evaluated rejection", () => {
  const inputs = make(), [cohort] = inputs.primary.evidenceGate.cohorts;
  cohort.sampleStart = "2030-01-01";
  cohort.fundedMonths = 8;
  assert.equal(summarizeForwardWindow(inputs, now).primaryScreen.stage, "awaiting_mature_evidence");
  cohort.candidates[0].state = "source_verification_pending";
  assert.equal(summarizeForwardWindow(inputs, now).primaryScreen.stage, "evidence_checks_pending");
  cohort.fundedMonths = 60;
  cohort.primaryMark = "2030-11-25";
  cohort.candidates[0].state = "did_not_clear_screen";
  assert.equal(summarizeForwardWindow(inputs, now).primaryScreen.stage, "no_qualifying_evidence");
});

test("An unavailable check does not erase a verified branch or imply a zero count", () => {
  const inputs = make();
  inputs.five = null;
  inputs.rights = { scope: "operator_confirmation_only_not_legal_verification", status: "research_rights_not_confirmed" };
  const out = summarizeForwardWindow(inputs, now);
  assert.deepEqual(out.unavailableChecks, ["five"]);
  assert.equal(out.alignment, "incomplete_verification");
  assert.equal(out.shallowOne.status, "awaiting_start");
  assert.equal(out.fiveDay.scoredSchedules, null);
  assert.equal(out.fiveDay.rightsStatus, "research_rights_not_confirmed");
});

test("Do not join cross-day, mismatching or non-conservative source reports as eligible evidence", () => {
  const inputs = make();
  inputs.source = { asOf, scope: "read_only_historical_input_readiness_not_cutoff_evidence",
    status: "buffered_history_ready_preflight_only", date: "2030-12-02", expectedBufferedDay: "2030-11-27" };
  assert.equal(summarizeForwardWindow(inputs, now).fiveDay.sourceStatus, "source_window_unmatched");
  inputs.source.expectedBufferedDay = "2030-11-28";
  assert.equal(summarizeForwardWindow(inputs, now).fiveDay.sourceStatus, "buffered_history_ready_preflight_only");
  assert.equal(summarizeForwardWindow(inputs, now).fiveDay.archivedPairCoverage, "not_verified_by_this_check");
  inputs.five.verifiedMarketThrough = "2030-11-28";
  assert.equal(summarizeForwardWindow(inputs, now).alignment, "market_archive_mismatch");
  inputs.five.verifiedMarketThrough = "2030-11-29";
  inputs.five.date = "2030-12-03";
  assert.equal(summarizeForwardWindow(inputs, now).alignment, "candidate_window_mismatch");
  assert.equal(summarizeForwardWindow(inputs, now + 180000).alignment, "incomplete_verification");
});

test("An optional FRED probe distinguishes missing data, a failed feed, and source coverage", () => {
  const input = make();
  assert.equal("fredProbe" in summarizeForwardWindow(input, now).fiveDay, false);
  const date = input.five.date, expectedBufferedDay = input.five.expectedBufferedDay;
  input.fred = { asOf, scope: "public_fred_files_probe_not_archival_evidence", date, expectedBufferedDay,
    requestedThrough: expectedBufferedDay, status: "fred_inputs_unavailable", feeds: {
      VXNCLS: { status: "csv_checked", latestDay: "2030-11-27" },
      VIXCLS: { status: "transport_unavailable" }
    } };
  const first = summarizeForwardWindow(input, now);
  assert.equal(first.alignment, "reports_current");
  assert.deepEqual(first.fiveDay.fredProbe.missingBufferedSession, ["VXNCLS"]);
  assert.deepEqual(first.fiveDay.fredProbe.unverifiedFeeds, ["VIXCLS"]);
  assert.equal(first.shallowOne.needsVolatilityPair, false);
  input.fred.feeds.VXNCLS.latestDay = expectedBufferedDay;
  input.fred.feeds.VIXCLS = { status: "csv_checked", latestDay: expectedBufferedDay };
  input.fred.status = "buffered_history_ready_preflight_only";
  const ready = summarizeForwardWindow(input, now).fiveDay;
  assert.equal(ready.fredProbe.bothFeedsHaveRequiredDate, true);
  assert.equal(ready.fredProbe.countsAsCutoffEvidence, false);
  assert.equal(ready.fredProbe.verifiesResearchRights, false);
  assert.equal(ready.archivedPairCoverage, "not_verified_by_this_check");
  assert.equal(ready.rightsStatus, "not_checked");
});

test("Do not reuse a FRED probe from a different or stale window", () => {
  const input = make();
  input.fred = { asOf, scope: "public_fred_files_probe_not_archival_evidence", date: input.five.date,
    expectedBufferedDay: "2030-11-27", requestedThrough: "2030-11-27" };
  let result = summarizeForwardWindow(input, now);
  assert.deepEqual(result.unavailableChecks, ["fred"]);
  assert.equal(result.fiveDay.fredProbe.status, "source_window_unmatched");
  input.fred.asOf = new Date(now - 121_000).toISOString();
  result = summarizeForwardWindow(input, now);
  assert.deepEqual(result.unavailableChecks, ["fred"]);
  assert.equal(result.fiveDay.fredProbe.status, "verification_unavailable");
});

function continuityFixture() {
  const input = make(), start = "2030-10-01";
  input.primary.evidenceGate.cohorts = ["indexReview", "cathay", "southern", "southernPostDrop", "southernPullback"].map((key) => ({
    key, primaryMonths: 60, fundedMonths: 0, sampleStart: start, primaryMark: null,
    candidates: [{ candidate: "a", state: "awaiting_mature_window" }]
  }));
  input.primary.qdii = [
    { start, shareCode: "160213", todayAction: "check_channel_cutoff_and_capture", pendingPublishedNav: [], archive: {} },
    { start, shareCode: "021000", todayAction: "check_channel_cutoff_and_capture", pendingPublishedNav: [], archive: {} }
  ];
  return input;
}

test("An earlier Cathay cutoff invalidates only its per-fund collection action", () => {
  const input = continuityFixture(), day = "2030-12-01";
  const before = Date.parse(day + "T13:29:59+08:00"), boundary = before + 1000;
  for (const key of ["fund", "shallow", "five", "primary"]) input[key].asOf = new Date(before).toISOString();
  const [cathay, southern] = input.primary.qdii;
  for (const [row, cutoff] of [[cathay, "13:30"], [southern, "14:30"]]) {
    row.collectionChain = { status: "opening_linked_to_fred_inputs", confirmedChannelCutoffLocal: cutoff,
      protocolLatestCutoffLocal: "15:00", channelCutoffElapsed: false, createsScore: false, canBackdateOpening: false };
  }
  const result = summarizeForwardWindow(input, boundary);
  const [a, b] = result.fundContinuity.funds;
  assert.equal(a.collection.status, "recheck_after_cutoff_boundary");
  assert.equal(a.collection.channelCutoffElapsed, null);
  assert.equal(b.collection.status, "opening_linked_to_fred_inputs");
  assert.equal(b.collection.channelCutoffElapsed, false);
  assert.equal(result.primaryScreen.state, "keep_benchmark");
});

test("Per-fund actions awaiting the prior close are invalidated when the summary crosses that shared boundary", () => {
  const input = continuityFixture(), day = "2030-12-02";
  const boundary = Date.parse(day + "T05:00:00+08:00");
  input.fund.nextFundCollectionWindow.earliestMarketCheckShanghai = day + "T05:00:00+08:00";
  for (const report of Object.values(input)) report.asOf = new Date(boundary - 1000).toISOString();
  for (const row of input.primary.qdii) row.collectionChain = { status: "awaiting_prior_us_close",
    protocolLatestCutoffLocal: "15:00", channelCutoffElapsed: null, createsScore: false, canBackdateOpening: false };
  const after = summarizeForwardWindow(input, boundary);
  assert.equal(after.candidateClose.status, "verification_unavailable");
  assert.ok(after.fundContinuity.funds.every(({ collection }) => collection.status === "recheck_after_market_close_boundary"));
  assert.equal(after.writesEvidence, false);
  input.primary.qdii[0].collectionChain.status = "verified_closed";
  assert.equal(summarizeForwardWindow(input, boundary).fundContinuity.funds[0].collection.status, "verified_closed");
});

test("An earlier unpriced NAV does not hide a later non-backfillable opening gap", () => {
  const input = continuityFixture();
  Object.assign(input.primary.qdii[1], {
    firstMissingForValuation: { date: "2030-11-26", reason: "awaiting_published_nav" },
    pendingPublishedNav: ["2030-11-26"],
    firstPastAvailabilityGap: "2030-11-27"
  });
  const out = summarizeForwardWindow(input, now);
  const [, southern] = out.fundContinuity.funds;
  assert.equal(southern.firstValuationGap.reason, "awaiting_published_nav");
  assert.deepEqual(southern.pendingPublishedNav, { count: 1, earliestDate: "2030-11-26" });
  assert.equal(southern.firstNonBackfillableAvailabilityDate, "2030-11-27");
  assert.deepEqual(out.fundContinuity.blockedPrimaryCohorts, ["southern", "southernPostDrop", "southernPullback"]);
  assert.equal(out.fundContinuity.canBackdateAvailability, false);
  assert.equal(out.primaryScreen.state, "keep_benchmark");
  assert.equal(out.authorizesChange, false);
});

test("A missed current cutoff affects only unfinished or later-settling fund windows", () => {
  const input = continuityFixture();
  const cathay = input.primary.evidenceGate.cohorts.find(({ key }) => key === "cathay");
  cathay.fundedMonths = 60;
  cathay.primaryMark = "2030-11-29";
  cathay.candidates[0].state = "did_not_clear_screen";
  input.primary.qdii[0].todayAction = "pre_cutoff_evidence_window_elapsed";
  input.primary.qdii[1].todayAction = "pre_cutoff_evidence_window_elapsed";
  const { fundContinuity } = summarizeForwardWindow(input, now);
  assert.equal(fundContinuity.funds[0].firstNonBackfillableAvailabilityDate, "2030-12-01");
  assert.deepEqual(fundContinuity.blockedPrimaryCohorts, ["southern", "southernPostDrop", "southernPullback"]);
});

test("A broken archive prefix needs source inspection rather than assuming an irrecoverable missed opening", () => {
  const input = continuityFixture();
  const gap = { date: "2030-11-26", reason: "source_object_missing" };
  Object.assign(input.primary.qdii[1], { todayAction: "archive_prefix_unverified",
    archive: { firstUnarchived: gap }, firstPastAvailabilityGap: gap.date });
  const { fundContinuity } = summarizeForwardWindow(input, now);
  const [, southern] = fundContinuity.funds;
  assert.equal(southern.status, "inspect_original_receipt_and_sources");
  assert.deepEqual(southern.sourceGap, gap);
  assert.equal(southern.firstNonBackfillableAvailabilityDate, null);
  assert.deepEqual(fundContinuity.blockedPrimaryCohorts, []);
});
