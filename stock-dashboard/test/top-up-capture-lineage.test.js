const assert = require("node:assert/strict");
const test = require("node:test");
const { auditCaptureLineage } = require("../lib/top-up-capture-lineage-audit");

const market = [{ date: "2030-05-01", adjustedClose: 100 }, { date: "2030-05-02", adjustedClose: 101 }];
const captureHistory = [
  { through: "2030-05-01", capturedAt: "2030-05-02T01:00:00.000Z", captureSha256: "a", status: "archive_unusable" },
  { through: "2030-05-02", capturedAt: "2030-05-03T04:00:00.000Z", captureSha256: "b", status: "verified_saved_inputs" }
];
const open = (date, priorCloseDate, priorClose, time) => ({ recordedAt: date + "T" + time + ":00.000Z",
  entry: { kind: "open", date, priorCloseDate, priorClose } });
const cohort = (receipts, firstUnarchived = null) => ({ protocol: { id: "fictional-model", start: "2030-05-02" },
  archive: { receipts, firstUnarchived } });

test("capture lineage distinguishes a missing pre-receipt capture, missing bytes and an unreconciled close", () => {
  const qt = cohort([
    open("2030-05-01", "2030-04-30", 98, "02:00"),
    open("2030-05-02", "2030-05-01", 100, "02:00"),
    open("2030-05-03", "2030-05-02", 101, "02:00"),
    open("2030-05-04", "2030-05-02", 999, "02:00"),
    open("2030-05-05", "2030-05-02", 101, "02:00"),
    { entry: { kind: "closed", date: "2030-05-06" } }
  ]);
  const result = auditCaptureLineage({ captureHistory, market, qdiiArchives: [qt] });
  assert.equal(result.unverifiedCaptures, 1);
  assert.equal(result.cohorts[0].openReceipts, 4);
  assert.equal(result.cohorts[0].linked, 1);
  assert.equal(result.cohorts[0].status, "capture_link_gaps");
  assert.deepEqual(result.cohorts[0].opens.map(({ status }) => status), [
    "historical_capture_inputs_unverified", "no_pre_receipt_capture", "close_not_reconciled", "linked_to_saved_inputs"
  ]);
});

test("an incomplete fund source prefix or no applicable open receipt cannot count as verified", () => {
  const rows = auditCaptureLineage({ captureHistory, market,
    qdiiArchives: [cohort([]), cohort([open("2030-05-05", "2030-05-02", 101, "02:00")],
      { date: "2030-05-06", kind: "nav" })] }).cohorts;
  assert.deepEqual(rows.map(({ status }) => status), ["no_open_receipts", "fund_source_prefix_incomplete"]);
  assert.equal(rows[1].linked, 1);
  assert.throws(() => auditCaptureLineage({ captureHistory: [], market, qdiiArchives: [] }), /verified local index archive/);
});

test("an unusable older capture cannot mask a valid alternative before the same receipt", () => {
  const [after] = auditCaptureLineage({ captureHistory, market,
    qdiiArchives: [cohort([open("2030-05-05", "2030-05-01", 100, "02:00")])] }).cohorts;
  assert.equal(after.opens[0].status, "linked_to_saved_inputs");
  assert.equal(after.opens[0].witnessCaptureSha256, "b");
  const [before] = auditCaptureLineage({ captureHistory, market,
    qdiiArchives: [cohort([open("2030-05-03", "2030-05-01", 100, "02:00")])] }).cohorts;
  assert.equal(before.opens[0].status, "historical_capture_inputs_unverified");
  assert.equal(before.opens[0].witnessCaptureSha256, "a");
});
