const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { digest } = require("../lib/top-up-forward");
const { readSouthernStatusBytes } = require("../lib/qdii-southern-preflight");
const { auditPublicObservations, auditPublicObservationRange, findObservedNasdaqEod } = require("../lib/top-up-public-observation");
const { capturePublicObservation } = require("../lib/top-up-public-observation-capture");

function fixture(t, overrides = {}, { directory: existing, fredClose } = {}) {
  const directory = existing ?? fs.mkdtempSync(join(tmpdir(), "top-up-public-observation-"));
  if (!existing) t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const write = (data, suffix) => {
    const body = Buffer.from(typeof data === "string" ? data : JSON.stringify(data));
    const sha = digest(body);
    fs.writeFileSync(join(directory, sha + suffix), body);
    return sha;
  };
  const date = "2031-06-03", expectedDate = "2031-06-02", adjustedClose = 101.23;
  const stamp = expectedDate + "T00:00:00";
  const raw = { code: "ETS-5BP00000", data: { currentDate: "2031\u5e746\u67083\u65e5",
    fundlist: [{ fundCode: "021000", sgStatus: "1" }] } };
  const rawSha256 = {
    ndx: write({ aaData: [{ TradeDate: stamp, TimeStamp: stamp, Currency: "USD", Value: 101.234 }],
      iTotalRecords: 1, iTotalDisplayRecords: 1 }, ".nasdaq-ndx-eod.json"),
    dealing: write(raw, ".southern-status.json"),
    fred: write("observation_date,NASDAQ100\n2031-05-30,100\n2031-06-02," + (fredClose ?? "") + "\n", ".fred-ndx.csv")
  };
  write({ kind: "public_source_reference_not_cutoff_evidence", date, expectedDate, officialEod: { date: expectedDate, adjustedClose },
    officialPublicStatus: readSouthernStatusBytes(Buffer.from(JSON.stringify(raw))), rawSha256,
    startedAt: "2031-06-03T03:00:00.000Z", observedAt: "2031-06-03T03:01:00.000Z",
    fredPriorStatus: { status: fredClose == null ? "prior_close_not_available" : "available", expectedDate },
    scoringJournalWritten: false, receiptWritten: false, canBackdate: false, ...overrides }, ".observation.json");
  return { directory, date, expectedDate, adjustedClose, rawSha256, asOf: "2031-06-03T03:05:00.000Z",
    calendar: { calendarVerifiedThrough: "2031-12-31", closedDates: [] }, market: [], captures: [], receipts: [] };
}

test("An original public source observation proves neither channel availability nor live cutoff", (t) => {
  const inputs = fixture(t);
  const audit = auditPublicObservations(inputs);
  assert.equal(audit.observations[0].fredThroughAtObservation, "2031-05-30");
  assert.equal(audit.observations[0].fredStatus, "waiting_for_verified_fred");
  assert.equal(audit.cutoffTiming.cutoffBasis, "illustrative_only");
  assert.equal(audit.cutoffTiming.fundReceiptVerified, false);
  assert.equal(audit.createsCutoffEvidence, false);
  assert.equal(audit.authorizesChange, false);
});

test("A later numeric match does not erase a cutoff miss or manufacture an open receipt", (t) => {
  const inputs = fixture(t);
  const market = [{ date: inputs.expectedDate, adjustedClose: inputs.adjustedClose }];
  const reported = { ...inputs, asOf: "2031-06-03T09:00:00.000Z", market,
    captures: [{ through: inputs.expectedDate, capturedAt: "2031-06-03T06:45:00.000Z", status: "verified_saved_inputs" }],
    receipts: [{ recordedAt: "2031-06-03T05:50:00.000Z", entry: { kind: "open", date: inputs.date,
      priorCloseDate: inputs.expectedDate, priorClose: inputs.adjustedClose, cutoffLocal: "14:00" } }] };
  const audit = auditPublicObservations(reported);
  assert.equal(audit.observations[0].fredStatus, "matched");
  assert.equal(audit.cutoffTiming.status, "first_verified_capture_at_or_after_cutoff");
  assert.equal(audit.cutoffTiming.beforeReceipt, false);
  const onlyReference = auditPublicObservations({ ...reported, receipts: [] });
  assert.equal(onlyReference.cutoffTiming.status, "before_cutoff");
  assert.equal(onlyReference.cutoffTiming.fundReceiptVerified, false);
  const mismatch = auditPublicObservations({ ...reported, market: [{ ...market[0], adjustedClose: 101.22 }] });
  assert.equal(mismatch.observations[0].fredStatus, "fred_mismatch");
  assert.equal(mismatch.cutoffTiming.status, "open_receipt_close_unreconciled");
  const closed = auditPublicObservations({ ...reported, receipts: [{ entry: { kind: "closed", date: inputs.date } }] });
  assert.equal(closed.cutoffTiming, null);
  assert.equal(closed.observations[0].fredStatus, "matched");
});

test("Hash, source values and observation chronology are checked before comparing", (t) => {
  const inputs = fixture(t);
  fs.appendFileSync(join(inputs.directory, inputs.rawSha256.ndx + ".nasdaq-ndx-eod.json"), " ");
  assert.throws(() => auditPublicObservations(inputs), /hash mismatch/);
  assert.throws(() => auditPublicObservations(fixture(t, { officialEod: {} })), /does not reconcile/);
  assert.throws(() => auditPublicObservations(fixture(t, { observedAt: "2031-06-03T07:00:00.000Z" })), /time or scope/);
});

test("A public range counts dates once and distinguishes paired pulls, verified archive, and independently timed receipts", (t) => {
  const x = fixture(t);
  fixture(t, { startedAt: "2031-06-03T04:00:00.000Z", observedAt: "2031-06-03T04:01:00.000Z" },
    { directory: x.directory, fredClose: x.adjustedClose });
  const inputs = { ...x, from: x.date, through: "2031-06-04", asOf: "2031-06-04T09:00:00.000Z" };
  const first = auditPublicObservationRange(inputs);
  assert.deepEqual(first.counts, { assessedDates: 2, publicReferenceDates: 1, pairedFredMissingDates: 1, pairedFredMatchedDates: 1,
    sourceConflictDates: 0, verifiedOpenReceiptDates: 0, publicReferenceBeforeReceiptAndCutoffDates: 0,
    pairedFredMissingBeforeReceiptAndCutoffDates: 0 });
  const [day, next] = first.observations;
  assert.equal(day.publicPackets, 2);
  assert.equal(day.officialEodAt, "2031-06-03T03:01:00.000Z");
  assert.equal(day.pairedFredMissingAt, "2031-06-03T03:01:00.000Z");
  assert.equal(day.pairedFredMatchedAt, "2031-06-03T04:01:00.000Z");
  assert.equal(day.reconciliation, "waiting_for_verified_fred");
  assert.equal(day.verifiedFredAt, null);
  assert.equal(next.reconciliation, "no_public_reference");
  const receipt = { recordedAt: "2031-06-03T03:30:00.000Z", entry: { kind: "open", date: x.date,
    priorCloseDate: x.expectedDate, priorClose: x.adjustedClose, cutoffLocal: "14:00" } };
  const archive = { ...inputs, market: [{ date: x.expectedDate, adjustedClose: x.adjustedClose }],
    captures: [{ through: x.expectedDate, capturedAt: "2031-06-03T06:45:00.000Z", status: "verified_saved_inputs" }], receipts: [receipt] };
  const result = auditPublicObservationRange(archive);
  assert.equal(result.observations[0].reconciliation, "matched_verified_fred");
  assert.equal(result.observations[0].cutoffTiming, "first_verified_capture_at_or_after_cutoff");
  assert.equal(result.counts.pairedFredMissingBeforeReceiptAndCutoffDates, 1);
  assert.equal(result.createsCutoffEvidence, false);
  assert.equal(result.authorizesChange, false);
  const atCutoff = { ...receipt, entry: { ...receipt.entry, cutoffLocal: "11:01" } };
  assert.equal(auditPublicObservationRange({ ...archive, receipts: [atCutoff] }).counts.publicReferenceBeforeReceiptAndCutoffDates, 0);
  const closed = { entry: { kind: "closed", date: x.date } };
  assert.deepEqual(auditPublicObservationRange({ ...inputs, receipts: [closed] }).excludedReferenceDates, [x.date]);
});

test("A later match does not erase a conflicting raw FRED response in the public range", (t) => {
  const x = fixture(t, {}, { fredClose: 101.22 });
  const report = auditPublicObservationRange({ ...x, from: x.date, through: x.date,
    market: [{ date: x.expectedDate, adjustedClose: x.adjustedClose }] });
  assert.equal(report.counts.sourceConflictDates, 1);
  assert.equal(report.observations[0].pairedFredMatchedAt, null);
  assert.throws(() => auditPublicObservationRange({ ...x, from: "2031-02-01", through: x.date }), /at most 92/);
});

test("Only a hash-verified same-day observation of the exact completed prior close can be reused", (t) => {
  const x = fixture(t);
  const reuse = { ...x, date: x.date, expectedDate: x.expectedDate };
  const saved = findObservedNasdaqEod(reuse);
  assert.equal(saved.observedAt, "2031-06-03T03:01:00.000Z");
  assert.equal(digest(saved.bytes), x.rawSha256.ndx);
  assert.throws(() => findObservedNasdaqEod({ ...reuse, expectedDate: "2031-05-30" }), /exact completed prior close/);
  assert.throws(() => findObservedNasdaqEod({ ...reuse, asOf: "2031-06-03T03:00:30.000Z" }), /time or scope/);
  assert.equal(findObservedNasdaqEod({ ...reuse, date: "2031-06-04", expectedDate: x.date,
    asOf: "2031-06-04T03:00:00.000Z" }), null);
  fixture(t, { observedAt: "2031-06-03T03:02:00.000Z" }, { directory: x.directory, fredClose: 101.22 });
  assert.throws(() => findObservedNasdaqEod(reuse), /observations conflict/);
});

function acquisition(t, times) {
  const directory = fs.mkdtempSync(join(tmpdir(), "top-up-public-capture-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const date = "2031-06-03", expected = "2031-06-02", opening = "2031-06-02T00:00:00";
  const quoted = { aaData: [{ TradeDate: opening, TimeStamp: opening, Currency: "USD", Value: 101.234 }],
    iTotalRecords: 1, iTotalDisplayRecords: 1 };
  const encoded = (body) => Buffer.from(JSON.stringify(body));
  const stamp = ["2031-06-03T03:00:00.000Z", "2031-06-03T03:00:02.000Z"];
  const ticks = (times ?? stamp).slice();
  const calendar = { calendarVerifiedThrough: "2031-12-31", closedDates: [] };
  let requests = 0;
  return { directory, calendar, date, expected, get requests() { return requests; }, params: { directory, calendar, from: date,
    clock: () => ticks.shift(), loadFred: async (day) => {
      requests++;
      assert.equal(day, expected);
      return Buffer.from("observation_date,NASDAQ100\n2031-05-30,100\n2031-06-02,\n");
    }, loadNasdaq: async (day) => {
      requests++;
      assert.equal(day, expected);
      return { bytes: encoded(quoted), close: { date: expected, adjustedClose: 101.23 } };
    }, loadSouthern: async () => { requests++; return encoded({ code: "ETS-5BP00000", data: { currentDate: "2031\u5e746\u67083\u65e5",
      fundlist: [{ fundCode: "021000", sgStatus: "1" }] } }); } } };
}

test("Capture uses only today's required public inputs and offline audit verifies the generated packet", async (t) => {
  const x = acquisition(t);
  const report = await capturePublicObservation(x.params);
  assert.equal(x.requests, 3);
  assert.equal(report.date, x.date);
  assert.equal(report.expectedDate, x.expected);
  assert.equal(report.rawFredComparison, "not_yet_present");
  assert.equal(report.officialEod.adjustedClose, 101.23);
  assert.equal(report.receiptWritten, false);
  assert.equal(report.createsCutoffEvidence, false);
  assert.equal(fs.readdirSync(x.directory).length, 4);
  const result = auditPublicObservations({ directory: x.directory, date: x.date, calendar: x.calendar,
    asOf: "2031-06-03T03:03:00.000Z", market: [], captures: [], receipts: [] });
  assert.equal(result.observations[0].sha256, report.observationSha256);
  assert.equal(result.cutoffTiming.cutoffBasis, "illustrative_only");
});

test("Capture fails closed before the prior close, at the boundary, or when a source is stale", async (t) => {
  const early = acquisition(t, ["2031-06-02T19:59:00.000Z"]);
  await assert.rejects(capturePublicObservation(early.params), /prior Nasdaq session/);
  assert.equal(early.requests, 0);
  const late = acquisition(t, ["2031-06-03T06:59:59.000Z", "2031-06-03T07:00:00.000Z"]);
  await assert.rejects(capturePublicObservation(late.params), /nothing saved/);
  assert.equal(fs.readdirSync(late.directory).length, 0);
  const stale = acquisition(t);
  const statusBytes = await stale.params.loadSouthern();
  const oldStatus = JSON.parse(statusBytes.toString("utf8"));
  oldStatus.data.currentDate = "2031\u5e746\u67082\u65e5";
  await assert.rejects(capturePublicObservation({ ...stale.params, loadSouthern: async () => Buffer.from(JSON.stringify(oldStatus)) }),
    /do not match today's expected sources/);
  assert.equal(fs.readdirSync(stale.directory).length, 0);
  const misdated = acquisition(t);
  const loadNasdaq = async (day) => {
    const packet = await misdated.params.loadNasdaq(day);
    const incorrect = JSON.parse(packet.bytes.toString("utf8"));
    incorrect.aaData[0].TradeDate = "2031-05-30T00:00:00";
    return { ...packet, bytes: Buffer.from(JSON.stringify(incorrect)) };
  };
  await assert.rejects(capturePublicObservation({ ...misdated.params, loadNasdaq }), /exact completed date/);
  assert.equal(fs.readdirSync(misdated.directory).length, 0);
});
