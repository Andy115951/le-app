const test = require("node:test");
const assert = require("node:assert/strict");
const { auditFundWindow, auditTopUpNominationSources, auditTopUpObservedFundSources } = require("../lib/top-up-nomination-source-audit");

const start = "2030-12-02", mark = "2030-12-03", previous = "2030-11-29";
const protocol = { id: "synthetic-southern", shareCode: "021000", start };
const open = { recordedAt: "2030-12-02T04:00:00.000Z", entry: { date: start, kind: "open", priorCloseDate: previous, priorClose: 100 } };
const nav = { entry: { date: start, kind: "nav" } };
const closed = { entry: { date: mark, kind: "closed" } };
const archive = (receipts = [open, nav, closed], firstUnarchived = null, nasdaqEodDates = []) => ({
  receipts, firstUnarchived, nasdaqEodDates });
const market = [{ date: previous, adjustedClose: 100 }];
const capture = (capturedAt) => [{ capturedAt, through: previous, status: "verified_saved_inputs" }];
const makeCohort = (key, candidate) => ({ key, sourceGroup: "southern_i_rmb_archive", sampleStart: start, primaryMark: mark, candidate });
const plain = makeCohort("southern", "localDip3"), pullback = makeCohort("southernPullback", "pullback7.5");
const gate = { cohorts: [plain, pullback], nominees: [plain, pullback].map(({ key, candidate, sourceGroup }) => ({
  cohort: key, candidate, sourceGroup })) };
const report = (archiveData = archive(), captureHistory) => auditTopUpNominationSources({ gate,
  qdiiArchives: [{ protocol, archive: archiveData }], captureHistory, market });

test("A later capture does not certify either candidate and verified provenance never authorizes change", () => {
  const late = report(archive(), capture("2030-12-02T04:01:00.000Z"));
  assert.equal(late.nomineesWithVerifiedFundSources, 0);
  assert.deepEqual(late.nominees.map(({ firstGap }) => firstGap), Array(2).fill({ date: start, reason: "no_pre_receipt_capture" }));
  const early = report(archive(), capture("2030-12-02T03:50:00.000Z"));
  assert.equal(early.nomineesWithVerifiedFundSources, 2);
  assert.equal(early.nominees[0].counts.priorFred, 1);
  assert.equal(early.authorizesChange, false);
  assert.equal(early.createsScore, false);
});

test("Reconciled official Nasdaq EOD counts separately and cannot substitute for a FRED-only cohort", () => {
  const out = report(archive(undefined, null, [start]), capture("2030-12-02T04:01:00.000Z"));
  const [general, fredOnly] = out.nominees;
  assert.equal(general.status, "sample_sources_verified_not_independent_confirmation");
  assert.equal(general.counts.reconciledNasdaqEod, 1);
  assert.equal(general.counts.priorFred, 0);
  assert.equal(fredOnly.status, "source_gap");
  assert.equal(fredOnly.firstGap.reason, "no_pre_receipt_capture");
});

test("A still-unreconciled official backup is pending only for the ordinary cohort", () => {
  const pending = { date: start, reason: "nasdaq_eod_awaiting_reconciliation" };
  const timingGap = { date: start, reason: "no_pre_receipt_capture" };
  const witness = { date: start, status: timingGap.reason,
    nasdaqEod: { sourceVerified: true, fredStatus: "waiting_for_fred" } };
  const compare = (requireFred, records = archive(), link = witness) =>
    auditFundWindow({ archive: records, start, mark, links: [link], requireFred });
  const ordinary = compare(false);
  assert.equal(ordinary.status, "market_reconciliation_pending");
  assert.deepEqual(ordinary.firstPendingReconciliation, pending);
  assert.equal(ordinary.firstNonBackfillableTimingGap, null);
  const strict = compare(true);
  assert.equal(strict.status, "source_gap");
  assert.equal(strict.firstPendingReconciliation, null);
  assert.deepEqual(strict.firstNonBackfillableTimingGap, timingGap);
  const mismatch = { ...witness, nasdaqEod: { ...witness.nasdaqEod, fredStatus: "fred_mismatch" } };
  assert.equal(compare(false, archive(), mismatch).firstSourceGap.reason, "nasdaq_eod_not_reconciled");
  assert.deepEqual(compare(true, archive(), mismatch).firstNonBackfillableTimingGap, timingGap);
});

test("Waiting for a reconciliation cannot hide a later missed availability receipt", () => {
  const links = [{ date: start, status: "no_pre_receipt_capture", nasdaqEod: { sourceVerified: true, fredStatus: "waiting_for_fred" } }];
  const out = auditFundWindow({ archive: archive([open, nav]), start, mark, links, requireFred: false });
  assert.equal(out.status, "source_gap");
  assert.deepEqual(out.firstNonBackfillableTimingGap, { date: mark, reason: "missing_open_or_closed_receipt" });
  assert.deepEqual(out.firstPendingReconciliation, { date: start, reason: "nasdaq_eod_awaiting_reconciliation" });
});

test("An audit uses the cohort's mark and distinguishes absent availability from absent valuation", () => {
  const links = [{ date: start, status: "linked_to_saved_inputs" }];
  const check = (records) => auditFundWindow({ archive: records, start, mark, links, requireFred: true });
  assert.equal(check(archive([open, closed])).firstGap.reason, "published_nav_missing");
  assert.equal(check(archive([open, nav])).firstGap.reason, "missing_open_or_closed_receipt");
  assert.equal(check(archive(undefined, { date: mark })).firstGap.reason, "source_archive_prefix_incomplete");
  assert.equal(check(archive(undefined, { date: "2030-12-04" })).status,
    "sample_sources_verified_not_independent_confirmation");
});

test("An earlier missing NAV cannot mask a later opening gap, even before a candidate is nominated", () => {
  const input = { archiveVerified: true, qdiiArchives: [{ protocol, archive: archive([open]) }], market,
    captureHistory: capture("2030-12-02T03:50:00.000Z") };
  const audit = (asOf) => auditTopUpObservedFundSources({ ...input, asOf });
  const firstDay = audit("2030-12-02T07:30:00.000Z");
  assert.equal(firstDay.status, "awaiting_completed_trial_day");
  assert.ok(firstDay.funds.every((row) => row.through === null));
  const after = audit("2030-12-03T16:00:00.000Z");
  assert.equal(after.status, "checked_completed_days");
  assert.equal(after.createsScore, false);
  for (const row of after.funds) {
    assert.equal(row.through, mark);
    assert.equal(row.status, "source_gap");
    assert.deepEqual(row.firstSourceGap, { date: mark, reason: "missing_open_or_closed_receipt" });
    assert.deepEqual(row.firstMissingPublishedNav, { date: start, reason: "published_nav_missing" });
  }
  assert.equal(auditTopUpObservedFundSources({ ...input, archiveVerified: false, asOf: "2030-12-03T16:00:00.000Z" }).status,
    "verification_unavailable");
});
