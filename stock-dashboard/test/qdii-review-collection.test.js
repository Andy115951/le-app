const test = require("node:test");
const assert = require("node:assert/strict");
const { buildReviewCollection } = require("../lib/qdii-review-collection");
const protocol = require("../research-protocols/qdii-southern-review-forward-v1.json");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const dayMs = 86400000;
function context(asOf, through = "2026-12-01") {
  const last = Date.parse(through);
  const market = Array.from({ length: 399 }, (_, i) => new Date(last - (398 - i) * dayMs))
    .filter((date) => ![0, 6].includes(date.getUTCDay()) && date.toISOString().slice(0, 10) !== "2026-11-26")
    .map((date) => ({ date: date.toISOString().slice(0, 10), adjustedClose: date < new Date("2026-11-27") ? 100 : 84 }));
  return { asOf, market, receipts: [], captureHistory: [{ capturedAt: "2026-12-02T03:00:00.000Z", through, status: "verified_saved_inputs" }],
    protocol, southern,
    forward: { status: "awaiting_start", observations: [], observedReviews: 0, scoredReviews: 0, firstMissing: null },
    pullback: { start: "2026-12-01", status: "awaiting_start", cutoffVerifiedDealingDays: 0, firstMissing: null },
    calendar: { calendarVerifiedThrough: "2027-01-01", closedDates: ["2026-11-26"] },
    checkedMarket: { through, waitingForConfirmedCloses: [] } };
}

const open = (date, priorCloseDate, recordedAt, priorClose = 84) => ({
  recordedAt, entry: { date, kind: "open", priorCloseDate, priorClose, cutoffLocal: "14:00", limitCents: 20000, minOrderCents: 100 }
});

test("trial collection can start a day before the first new US review becomes observable", () => {
  const input = context("2026-11-28T10:00:00.000Z", "2026-11-27");
  input.captureHistory[0].capturedAt = "2026-11-28T08:00:00.000Z";
  const report = buildReviewCollection(input);
  assert.equal(report.state, "before_trial_start");
  assert.equal(report.nextFundCollectionDate, "2026-12-01");
  assert.equal(report.nextExpectedUsPriorClose, "2026-11-30");
  assert.deepEqual(report.nextFundCollectionWindow, { date: "2026-12-01", priorCloseDate: "2026-11-30",
    earliestMarketCheckShanghai: "2026-12-01T05:00:00+08:00", protocolLatestCutoffShanghai: "2026-12-01T15:00:00+08:00",
    scope: "calendar_only_not_data_publication_or_channel_cutoff" });
  assert.equal(report.firstEligibleUsReviewCloseDate, "2026-12-01");
  assert.deepEqual(report.nextActions, { collection: { kind: "check_at_next_collection_window", window: report.nextFundCollectionWindow },
    publishedNavBacklog: null });
  assert.equal(report.earliestShanghaiReviewObservationDate, "2026-12-02");
  assert.equal(report.earliestDateIsCalendarOnly, true);
  assert.equal(report.today.fundAvailability, "unknown");
  assert.deepEqual(report.currentRound.levels.map(({ status }) => status), ["hit_before_observation_window", "not_hit"]);
});

test("a usable market archive is not an open receipt and the latest tolerated time is not an actual cutoff", () => {
  const input = context("2026-12-02T04:00:00.000Z");
  const report = buildReviewCollection(input);
  assert.equal(report.state, "needs_verified_fund_availability_receipt");
  assert.equal(report.today.recordedCutoffLocal, null);
  assert.equal(report.today.fundAvailability, "unknown");
  assert.equal(report.nextFundCollectionDate, "2026-12-02");
  const late = buildReviewCollection({ ...input, asOf: "2026-12-02T07:00:00.000Z" });
  assert.equal(late.state, "no_availability_receipt_before_latest_allowed_cutoff");
  assert.equal(late.nextActions.collection.kind, "resume_at_next_collection_window");
  assert.equal(late.nextActions.collection.canBackdateReceipt, false);
  assert.equal(report.nextActions.collection.mustConfirmRealChannelCutoff, true);
  assert.equal(buildReviewCollection({ ...input, captureHistory: [] }).state, "needs_prior_close_archive");
  assert.equal(buildReviewCollection({ ...input, checkedMarket: { ...input.checkedMarket, waitingForConfirmedCloses: ["2026-11-30"] } }).state,
    "needs_prior_close_archive");
});

test("the planned US close boundary rolls correctly into Shanghai in both seasons", () => {
  const tryDate = (asOf, through) => {
    const input = context(asOf, through);
    return buildReviewCollection({ ...input, calendar: { ...input.calendar, calendarVerifiedThrough: "2027-12-31" } });
  };
  assert.equal(tryDate("2026-11-30T20:59:59.000Z", "2026-11-27").state, "awaiting_prior_us_close");
  const winter = tryDate("2026-11-30T21:00:00.000Z", "2026-11-27");
  assert.equal(winter.state, "needs_prior_close_archive");
  assert.deepEqual(winter.nextActions.collection, { kind: "verify_and_archive_prior_closes", neededThrough: "2026-11-30",
    earlierMarketGap: null, beforeOpenReceipt: true });
  assert.equal(winter.nextFundCollectionWindow.earliestMarketCheckShanghai, "2026-12-01T05:00:00+08:00");
  const summer = tryDate("2027-07-07T19:59:59.000Z", "2027-07-06");
  assert.equal(summer.state, "awaiting_prior_us_close");
  assert.equal(summer.nextFundCollectionWindow.earliestMarketCheckShanghai, "2027-07-08T04:00:00+08:00");
});

test("an open receipt needs a timely market capture and the same official prior value", () => {
  const input = context("2026-12-02T05:00:00.000Z");
  input.receipts = [open("2026-12-02", "2026-12-01", "2026-12-02T02:59:00.000Z")];
  assert.equal(buildReviewCollection(input).state, "open_receipt_missing_prior_capture");
  input.receipts = [open("2026-12-02", "2026-12-01", "2026-12-02T03:01:00.000Z", 90)];
  assert.equal(buildReviewCollection(input).state, "open_receipt_prior_close_not_reconciled");
  input.receipts = [open("2026-12-02", "2026-12-01", "2026-12-02T03:01:00.000Z")];
  const report = buildReviewCollection(input);
  assert.equal(report.state, "open_receipt_linked_to_prior_capture");
  assert.equal(report.today.recordedCutoffLocal, "14:00");
  assert.equal(report.publishedNavStillNeeded.count, 0);
  assert.equal(report.nextFundCollectionDate, "2026-12-03");
});

test("a journal timestamp without usable saved inputs cannot link an open receipt", () => {
  const input = context("2026-12-02T05:00:00.000Z");
  const timely = { ...input.captureHistory[0], status: "archive_unusable" };
  input.captureHistory = [timely];
  assert.equal(buildReviewCollection(input).state, "needs_prior_close_archive");
  input.receipts = [open("2026-12-02", "2026-12-01", "2026-12-02T03:01:00.000Z")];
  input.captureHistory.push({ ...timely, capturedAt: "2026-12-02T03:02:00.000Z", status: "verified_saved_inputs" });
  const report = buildReviewCollection(input);
  assert.equal(report.state, "open_receipt_prior_capture_inputs_unverified");
  assert.equal(report.today.openReceiptHasJournalCapture, true);
  assert.equal(report.today.openReceiptHasHistoricalCapture, false);
  assert.deepEqual(report.marketCaptures, { checked: 2, verified: 1 });
  assert.equal(report.nextActions.collection.kind, "inspect_original_receipt_and_capture");
  assert.equal(report.nextActions.collection.newCaptureCanRepairPastReceipt, false);
  timely.status = "verified_saved_inputs";
  assert.equal(buildReviewCollection(input).today.openReceiptHasHistoricalCapture, true);
});

test("an archived EOD close has a distinct reconciliation action, without satisfying strict receipt lineage", () => {
  const input = context("2026-12-02T05:00:00.000Z", "2026-11-30");
  input.receipts = [open("2026-12-02", "2026-12-01", "2026-12-02T03:01:00.000Z")];
  input.nasdaqEodDates = ["2026-12-02"];
  input.checkedMarket.waitingForConfirmedCloses = ["2026-12-01"];
  const pending = buildReviewCollection(input);
  assert.deepEqual(pending.today.nasdaqEod, { sourceVerified: true, fredStatus: "waiting_for_fred" });
  assert.equal(pending.nextActions.nasdaqEodReconciliation.createsEarlierFredWitness, false);
  assert.equal(pending.state, "open_receipt_missing_prior_capture");
  input.market.push({ date: "2026-12-01", adjustedClose: 85 });
  input.checkedMarket = { through: "2026-12-01", waitingForConfirmedCloses: [] };
  input.captureHistory.push({ through: "2026-12-01", capturedAt: "2026-12-02T03:02:00.000Z", status: "verified_saved_inputs" });
  const mismatch = buildReviewCollection(input);
  assert.equal(mismatch.nextActions.nasdaqEodReconciliation.items[0].status, "fred_mismatch");
  input.market.at(-1).adjustedClose = 84;
  const reconciled = buildReviewCollection(input);
  assert.equal(reconciled.today.nasdaqEod.fredStatus, "matched");
  assert.equal(reconciled.today.openReceiptHasHistoricalCapture, false);
  assert.equal(reconciled.state, "open_receipt_missing_prior_capture");
  assert.equal(reconciled.nextActions.nasdaqEodReconciliation, undefined);
});

function reviewDay(cap = 3000) {
  const input = context("2026-12-03T05:00:00.000Z", "2026-12-02");
  input.market.at(-1).adjustedClose = 79;
  input.captureHistory[0].capturedAt = "2026-12-03T03:00:00.000Z";
  input.receipts = [
    open("2026-12-01", "2026-11-30", "2026-12-01T03:00:00.000Z"),
    { recordedAt: "2026-12-02T03:00:00.000Z", entry: { kind: "closed", date: "2026-12-02" } },
    open("2026-12-03", "2026-12-02", "2026-12-03T03:01:00.000Z", 79)
  ];
  input.receipts.at(-1).entry.limitCents = cap;
  return input;
}

test("verifies a modeled first-day fill change without any NAV and without scoring the round", () => {
  const report = buildReviewCollection(reviewDay());
  const { rows: [row], stopped, through } = report.reviewExecutionPreview;
  assert.equal(stopped, null);
  assert.equal(through, "2026-12-03");
  assert.equal(row.status, "verified_first_day_modeled_not_scored");
  assert.equal(row.level, 20);
  assert.equal(row.waits, true);
  assert.deepEqual(row.firstDayFillsCents, { earliest: 3000, fixedOne: 2000, reviewDropOne: 2000 });
  assert.equal(row.changesVsEarliest, true);
  assert.equal(row.changesVsFixedOne, false);
  assert.equal(report.reviewEvidence.scoredEpisodes, 0);
  assert.equal(report.reviewConfirmation.state, "no_mature_reviews");
});

test("first-day access is not enough to change fills when the ordinary queue consumes capacity", () => {
  const input = reviewDay();
  input.receipts[0].entry.limitCents = 15000;
  const [row] = buildReviewCollection(input).reviewExecutionPreview.rows;
  assert.equal(row.firstDayHeadroomCents, 2000);
  assert.equal(row.waits, true);
  assert.equal(row.changesVsEarliest, false);
});

test("late evidence and an earlier missed receipt cannot create a priced or actionable review", () => {
  const input = reviewDay();
  input.captureHistory[0].capturedAt = "2026-12-03T03:02:00.000Z";
  const [row] = buildReviewCollection(input).reviewExecutionPreview.rows;
  assert.equal(row.status, "missing_pre_cutoff_market_capture");
  assert.equal("firstDayFillsCents" in row, false);
  input.receipts.splice(1, 1);
  const preview = buildReviewCollection(input).reviewExecutionPreview;
  assert.deepEqual(preview.stopped, { date: "2026-12-02", reason: "missing_pre_cutoff_fund_receipt" });
  assert.deepEqual(preview.rows, []);
});

test("an earlier gap can leave a later verified review identifiable without repairing the frozen score", () => {
  const input = reviewDay();
  input.receipts.splice(0, 2, open("2026-12-02", "2026-12-01", "2026-12-02T03:01:00.000Z"));
  const report = buildReviewCollection(input);
  assert.deepEqual(report.reviewExecutionPreview.stopped, { date: "2026-12-01", reason: "missing_pre_cutoff_fund_receipt" });
  const [row] = report.reviewExecutionAfterGap.observations;
  assert.equal(row.status, "bounded_after_gap_not_scored");
  assert.equal(row.triggerDate, "2026-12-02");
  assert.equal(row.headroomLowerCents, 3000);
  assert.equal(row.headroomUpperCents, 3000);
  assert.equal(row.vsEarliest, "changed");
  assert.equal(row.vsFixedOne, "unchanged");
  assert.equal(report.reviewEvidence.scoredEpisodes, 0);
});

test("uncertain DCA can straddle the fill-change threshold without turning a no-op into a win", () => {
  const input = reviewDay();
  input.receipts[0].entry.limitCents = 15000;
  input.receipts.splice(1, 1);
  const [bounded] = buildReviewCollection(input).reviewExecutionAfterGap.observations;
  assert.deepEqual([bounded.headroomLowerCents, bounded.headroomUpperCents], [2000, 3000]);
  assert.equal(bounded.vsEarliest, "uncertain");
  input.receipts.at(-1).entry.limitCents = 2000;
  const [noOp] = buildReviewCollection(input).reviewExecutionAfterGap.observations;
  assert.equal(noOp.vsEarliest, "unchanged");
});

test("a trigger that might first belong to an unverified date cannot be reassigned to a later opening", () => {
  const input = reviewDay();
  input.receipts.splice(1, 1);
  input.market.at(-2).adjustedClose = 79;
  const [row] = buildReviewCollection(input).reviewExecutionAfterGap.observations;
  assert.equal(row.status, "first_eligible_opening_uncertain");
  assert.deepEqual(row.triggerDates, ["2026-12-01"]);
  assert.equal("vsEarliest" in row, false);
});

test("a minimum order discontinuity keeps the largest possible DCA backlog inside the bounds", () => {
  const input = context("2026-12-04T05:00:00.000Z", "2026-12-03");
  input.market.at(-1).adjustedClose = 79;
  input.captureHistory[0].capturedAt = "2026-12-04T03:00:00.000Z";
  const first = open("2026-12-01", "2026-11-30", "2026-12-01T03:01:00.000Z");
  const beforeTrigger = open("2026-12-03", "2026-12-02", "2026-12-03T03:01:00.000Z");
  const atTrigger = open("2026-12-04", "2026-12-03", "2026-12-04T03:01:00.000Z", 79);
  first.entry.limitCents = 15100;
  Object.assign(beforeTrigger.entry, { limitCents: 1000, minOrderCents: 500 });
  atTrigger.entry.limitCents = 2300;
  input.receipts = [first, beforeTrigger, atTrigger];
  const [row] = buildReviewCollection(input).reviewExecutionAfterGap.observations;
  assert.deepEqual([row.headroomLowerCents, row.headroomUpperCents], [1801, 2300]);
  assert.equal(row.vsEarliest, "uncertain");
});

test("a post-gap local settlement prices 22 subsequent openings without bridging a second gap", () => {
  const input = context("2027-01-12T05:00:00.000Z", "2027-01-11");
  input.market = input.market.map((row) => row.date < "2026-12-02" ? row : { ...row, adjustedClose: 79 });
  input.captureHistory = [{ ...input.captureHistory[0], through: "2026-12-02", capturedAt: "2026-12-03T03:00:00.000Z" }];
  input.receipts = [open("2026-12-01", "2026-11-30", "2026-12-01T03:01:00.000Z")];
  const days = input.market.filter(({ date }) => date >= "2026-12-03");
  for (const { date } of days) {
    const prior = input.market.findLast((row) => row.date < date);
    input.receipts.push(open(date, prior.date, date + "T03:10:00.000Z", prior.adjustedClose),
      { recordedAt: "2027-01-12T04:00:00.000Z", entry: { kind: "nav", date, reinvestedNav: 1 } });
  }
  input.calendar.calendarVerifiedThrough = "2027-01-31";
  const complete = buildReviewCollection(input);
  const [row] = complete.reviewExecutionAfterGap.observations;
  assert.equal(row.settlement.status, "bounded_diagnostic_not_frozen_score");
  assert.equal(row.settlement.markDate, days[22].date);
  assert.equal(row.settlement.edgeVsEarliestPercent.direction, "tied_in_all_model_states");
  assert.equal(complete.reviewEvidence.scoredEpisodes, 0);
  input.receipts = input.receipts.filter(({ entry }) => entry.date !== "2026-12-10" || entry.kind !== "open");
  assert.deepEqual(buildReviewCollection(input).reviewExecutionAfterGap.observations[0].settlement,
    { status: "missing_verified_opening_before_mark", firstMissing: "2026-12-10", verifiedFutureOpenings: 4 });
});

test("past unpriced openings appear separately and verified closures are not retried as openings", () => {
  const input = context("2026-12-02T05:00:00.000Z");
  input.receipts = [open("2026-12-01", "2026-11-30", "2026-12-01T03:00:00.000Z"),
    { entry: { kind: "closed", date: "2026-12-02" } }, { entry: { kind: "closed", date: "2026-12-03" } }];
  const report = buildReviewCollection(input);
  assert.equal(report.state, "verified_fund_closure");
  assert.deepEqual(report.publishedNavStillNeeded, { count: 1, earliestOpenDate: "2026-12-01" });
  assert.deepEqual(report.nextActions.publishedNavBacklog, { kind: "check_for_published_nav", dates: ["2026-12-01"],
    affectsValuationOnly: true });
  assert.equal(report.nextFundCollectionDate, "2026-12-04");
  input.receipts.push({ entry: { kind: "nav", date: "2026-12-01" } });
  assert.equal(buildReviewCollection(input).publishedNavStillNeeded.count, 0);
  const outside = { ...input, calendar: { ...input.calendar, calendarVerifiedThrough: "2026-12-01" } };
  assert.equal(buildReviewCollection(outside).state, "unverified_calendar");
});

test("settled reviews, changed fills and distinct changing rounds are counted separately", () => {
  const input = context("2026-12-02T05:00:00.000Z");
  const matched = (episode, waits, changedFills) => ({ scoreStatus: "matched", episode, waits, changedFills,
    date: "2026-12-01", markDate: "2027-01-01", edgeVsEarliestPercent: changedFills ? 0.1 : 0,
    edgeVsFixedOnePoints: 0 });
  input.forward.observations = [
    matched("round-a", true, true), matched("round-a", true, true), matched("round-b", true, false),
    matched("round-c", false, false), { scoreStatus: "awaiting_day22_nav", episode: "future-a", date: "2026-12-02" },
    { scoreStatus: "missing_pre_cutoff_market_capture", episode: "future-b", date: "2026-12-02" }
  ];
  assert.deepEqual(buildReviewCollection(input).reviewEvidence, {
    scoredEpisodes: 3, changedFillEpisodes: 1, scoredChangedFills: 2, scoredUnchangedFills: 2,
    waitRequestedWithoutFillChange: 1, unscoredByReason: { awaiting_day22_nav: 1, missing_pre_cutoff_market_capture: 1 },
    scope: "evidence_counts_only_not_independent_trials_or_promotion"
  });
  input.forward.observations.push(matched("round-a", false, true));
  assert.throws(() => buildReviewCollection(input), /original wait and fill decisions/);
});

test("a new archived 20 percent market trigger is not a verified fund review", () => {
  const input = context("2026-12-03T05:00:00.000Z", "2026-12-02");
  input.market.at(-1).adjustedClose = 79;
  input.forward.through = "2026-12-02";
  input.receipts = [open("2026-12-02", "2026-12-01", "2026-12-02T03:01:00.000Z")];
  const report = buildReviewCollection(input);
  assert.equal(report.reviewEvidence.scoredEpisodes, 0);
  assert.equal(report.reviewConfirmation.state, "no_mature_reviews");
  assert.deepEqual(report.reviewConfirmation.pending, [{ scoreStatus: "market_trigger_pending_fund_alignment",
    episode: "2026-11-27", level: 20, date: null, earliestFundDate: "2026-12-03", markDate: null, triggerDate: "2026-12-02" }]);
  input.checkedMarket.waitingForConfirmedCloses = ["2026-12-01"];
  assert.deepEqual(buildReviewCollection(input).reviewConfirmation.pending, []);
  input.checkedMarket.waitingForConfirmedCloses = [];
  input.forward.through = "2026-12-03";
  input.receipts.push(open("2026-12-03", "2026-12-02", "2026-12-03T03:00:00.000Z", 79));
  assert.deepEqual(buildReviewCollection(input).reviewConfirmation.pending, []);
});
