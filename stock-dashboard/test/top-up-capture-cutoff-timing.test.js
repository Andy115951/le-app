const test = require("node:test");
const assert = require("node:assert/strict");
const { auditCaptureCutoffTiming } = require("../lib/top-up-capture-cutoff-timing");

const input = { from: "2026-12-01", through: "2026-12-01", asOf: "2026-12-01T10:00:00.000Z",
  calendar: { calendarVerifiedThrough: "2026-12-31", closedDates: ["2026-11-26"] },
  market: [{ date: "2026-11-30", adjustedClose: 123 }],
  captures: [{ capturedAt: "2026-12-01T05:00:00.000Z", through: "2026-11-30", status: "verified_saved_inputs" }],
  receipts: [] };
const check = (options = {}) => auditCaptureCutoffTiming({ ...input, ...options }).observations[0];

test("A local capture before an illustrative time is not a verified dealing day", () => {
  assert.equal(check().status, "before_cutoff");
  assert.equal(check().fundReceiptVerified, false);
  assert.equal(check().cutoffBasis, "illustrative_only");
  assert.equal(check({ hypotheticalCutoff: "13:00" }).status, "first_verified_capture_at_or_after_cutoff");
  assert.equal(check({ captures: [{ ...input.captures[0], status: "no_archive" }] }).status, "no_verified_capture");
  assert.equal(check({ captures: [], asOf: "2026-12-01T05:20:00.000Z" }).status, "awaiting_verified_capture");
});

test("An archived channel cutoff and original open receipt take precedence over an illustrative time", () => {
  const receipt = { recordedAt: "2026-12-01T04:59:59.999Z",
    entry: { kind: "open", date: "2026-12-01", cutoffLocal: "14:00", priorCloseDate: "2026-11-30", priorClose: 123 } };
  const recorded = check({ receipts: [receipt], hypotheticalCutoff: "08:00" });
  assert.equal(recorded.status, "before_cutoff_but_after_open_receipt");
  assert.equal(recorded.cutoffLocal, "14:00");
  assert.equal(recorded.matchesReceipt, true);
  receipt.entry.priorClose = 122;
  assert.equal(check({ receipts: [receipt] }).status, "open_receipt_close_unreconciled");
});

test("Nasdaq holidays and confirmed closed fund days are not counted, and future capture claims fail closed", () => {
  assert.deepEqual(auditCaptureCutoffTiming({ ...input, from: "2026-11-26", through: "2026-11-26" }).observations, []);
  assert.equal(check({ receipts: [{ entry: { kind: "closed", date: "2026-12-01" } }] }), undefined);
  assert.throws(() => check({ through: "2026-12-02" }), /non-future/);
  assert.throws(() => check({ asOf: "2026-11-30T20:55:00.000Z" }), /current inspection time/);
  assert.equal(check({ asOf: "2026-11-30T20:55:00.000Z", captures: [] }).status, "awaiting_prior_close");
});
