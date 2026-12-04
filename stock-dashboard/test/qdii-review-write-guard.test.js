const assert = require("node:assert/strict");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { assertSouthernOpenRecordingDate, checkReviewWriteEvidence, reviewRecordingClock } = require("../lib/qdii-review-write-guard");

const entry = { kind: "open", shareCode: "021000", date: "2026-12-01", priorCloseDate: "2026-11-30", priorClose: 130,
  cutoffLocal: "14:30" };
const start = entry.date;
const recordedAt = "2026-12-01T06:20:00.000Z";
const capture = { status: "verified_saved_inputs", through: entry.priorCloseDate, capturedAt: "2026-12-01T05:10:00.000Z",
  captureSha256: "1".repeat(64) };
const input = { entry, start, recordedAt, market: [{ date: entry.priorCloseDate, adjustedClose: 130 }],
  calendar: { calendarVerifiedThrough: "2027-12-31", closedDates: [] }, earlierGaps: [], captureHistory: [capture] };

test("only a matching prior close and a timely saved-input witness qualify", () => {
  assert.deepEqual(checkReviewWriteEvidence(input), { priorCloseDate: entry.priorCloseDate,
    captureSha256: capture.captureSha256, capturedAt: capture.capturedAt });
  for (const candidate of [{ ...capture, status: "no_archive" }, { ...capture, capturedAt: "2026-12-01T06:22:00.000Z" },
    { ...capture, through: "2026-11-27" }]) {
    assert.throws(() => checkReviewWriteEvidence({ ...input, captureHistory: [candidate] }), /original market capture/);
  }
  assert.throws(() => checkReviewWriteEvidence({ ...input, market: [{ date: entry.priorCloseDate, adjustedClose: 131 }] }), /reconcile/);
  assert.throws(() => checkReviewWriteEvidence({ ...input, earlierGaps: ["2026-11-27"] }), /earlier confirmed/);
  assert.throws(() => checkReviewWriteEvidence({ ...input, entry: { ...entry, priorCloseDate: "2026-11-27" } }), /expected completed/);
});

test("prepare a fresh timestamp after verifying and fail closed across cutoff or a clock rollback", () => {
  const run = (times) => reviewRecordingClock({ entry, start, clock: () => times.shift(), verify: (when) => {
    assert.equal(when, recordedAt);
  } })();
  assert.equal(run([recordedAt, "2026-12-01T06:22:00.000Z"]), "2026-12-01T06:22:00.000Z");
  assert.throws(() => run([recordedAt, "2026-12-01T06:30:00.000Z"]), /checked Shanghai cutoff/);
  assert.throws(() => run([recordedAt, "2026-12-01T06:19:00.000Z"]), /clock moved backward/);
});

test("reject a Southern open receipt when today's session is closed, even with a valid prior close", () => {
  const closed = { ...entry, date: "2026-12-25", priorCloseDate: "2026-12-24" };
  assert.throws(() => assertSouthernOpenRecordingDate(closed), /scheduled Nasdaq closure/);
  assert.doesNotThrow(() => assertSouthernOpenRecordingDate({ ...closed, kind: "closed" }));
  assert.doesNotThrow(() => assertSouthernOpenRecordingDate({ ...closed, kind: "nav" }));
  assert.doesNotThrow(() => assertSouthernOpenRecordingDate({ ...closed, date: "2026-12-24" }));
  assert.throws(() => checkReviewWriteEvidence({ ...input, calendar: { ...input.calendar, closedDates: [entry.date] } }),
    /scheduled Nasdaq closure/);
});

test("both manual CLI modes reject a Southern holiday before opening source files", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "southern-holiday-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entryFile = join(dir, "entry.json"), manifest = join(dir, "sources.json");
  writeFileSync(entryFile, JSON.stringify({ ...entry, date: "2026-12-25", priorCloseDate: "2026-12-24" }));
  writeFileSync(manifest, JSON.stringify({ items: [
    { role: "dealing", url: "https://www.nffund.com/nfwebApi/customer/subscriptionAndRedemptionStatus", file: "absent-status.json" },
    { role: "ndx", url: "https://fred.stlouisfed.org/series/NASDAQ100", file: "absent-ndx.csv" }
  ] }));
  const cli = join(__dirname, "../scripts/study-qdii-shadow-sources.js");
  for (const options of [[], ["--for-review"]]) {
    const result = spawnSync(process.execPath, [cli, "--southern-i", ...options, "record", entryFile, manifest], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /scheduled Nasdaq closure/);
    assert.equal(result.stdout, "");
  }
});
