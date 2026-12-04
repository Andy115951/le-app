import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildVxnCapture, captureLocalVxn, inspectLocalVxn, summarizeLocalVxn } from "../lib/vxn-local-evidence.mjs";
import availability from "../lib/qdii-prior-close.js";

const protocol = { id: "fictional-local-trial", shareCode: "021000", start: "2026-12-01" };
const calendar = availability.defaultPriorCloseCalendar;
const timely = "2026-12-01T05:00:00.000Z";
const csv = (date, format = "fred") => `${format === "fred" ? "observation_date,VXNCLS" : "date,close"}\n2026-11-25,21\n${date},22\n`;
const good = { protocol, calendar, format: "fred", cutoffLocal: "15:00", capturedAt: timely,
  snapshotSha256: "a".repeat(64), bytes: Buffer.from(csv("2026-11-30")) };

test("the local clock must be before cutoff and after the conservative VXN session end", () => {
  assert.equal(buildVxnCapture(good).availability, "expected_session_present_locally");
  assert.throws(() => buildVxnCapture({ ...good, capturedAt: "2026-11-30T21:14:59.000Z" }), /expected VXN session to end/);
  assert.equal(buildVxnCapture({ ...good, capturedAt: "2026-11-30T21:15:00.000Z" }).expectedVxnObservationDay, "2026-11-30");
  assert.throws(() => buildVxnCapture({ ...good, capturedAt: "2026-12-01T07:00:00.000Z" }), /at or after/);
  assert.throws(() => buildVxnCapture({ ...good, capturedAt: "2026-11-30T05:00:00.000Z" }), /outside the local evidence window/);
  assert.throws(() => buildVxnCapture({ ...good, bytes: Buffer.from(csv("2026-12-01")) }), /later session/);
  assert.throws(() => buildVxnCapture({ ...good, capturedAt: "2026-12-25T05:00:00.000Z" }), /eligible exchange weekday/);
  assert.equal(buildVxnCapture({ ...good, bytes: Buffer.from(csv("2026-11-27")) }).availability, "expected_session_absent_from_snapshot");
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "vxn-evidence-fixture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { protocol, calendar, directory: join(root, "evidence"), file: join(root, "sample.csv"), cutoffLocal: "15:00" };
}

test("a saved packet binds exact input bytes and rejects tampering or clock rollback", (t) => {
  const f = fixture(t);
  const raw = csv("2026-11-30", "authorized");
  writeFileSync(f.file, raw);
  const times = [timely, "2026-12-01T04:59:00.000Z"];
  assert.throws(() => captureLocalVxn({ ...f, format: "authorized", clock: () => times.shift() }), /moved backward/);
  assert.equal(existsSync(f.directory), false);
  const rec = captureLocalVxn({ ...f, format: "authorized", clock: () => timely });
  assert.deepEqual(inspectLocalVxn({ ...f, id: rec.id, asOf: timely }), rec);
  assert.throws(() => inspectLocalVxn({ ...f, id: rec.id, asOf: "2026-12-01T04:59:00.000Z" }), /after this inspection/);
  const path = join(f.directory, "inputs", rec.snapshotSha256 + ".vxn.csv");
  assert.equal(readFileSync(path, "utf8"), raw);
  writeFileSync(path, csv("2026-11-27", "authorized"));
  assert.throws(() => inspectLocalVxn({ ...f, id: rec.id, asOf: timely }), /matches its hash/);
});

test("pairing requires the archived fund cutoff, not the capture's declared upper bound", (t) => {
  const f = fixture(t), checkAt = "2026-12-01T07:01:00.000Z";
  const fundReceipts = [{ entry: { date: "2026-12-01", cutoffLocal: "13:30", priorCloseDate: "2026-11-30", kind: "open" } }];
  const status = (receipts = fundReceipts) => summarizeLocalVxn({ ...f, asOf: checkAt, fundReceipts: receipts });
  assert.equal(status().pairs[0].status, "no_local_capture");
  assert.equal(existsSync(f.directory), false);
  writeFileSync(f.file, csv("2026-11-30"));
  captureLocalVxn({ ...f, format: "fred", clock: () => "2026-12-01T05:30:00.000Z" });
  assert.equal(status().pairs[0].status, "no_capture_meets_recorded_cutoff");
  writeFileSync(f.file, csv("2026-11-27"));
  captureLocalVxn({ ...f, format: "fred", clock: () => timely });
  assert.equal(status().pairs[0].status, "paired_snapshot_without_expected_session");
  writeFileSync(f.file, csv("2026-11-30"));
  captureLocalVxn({ ...f, format: "fred", clock: () => timely });
  assert.equal(status([]).pairedPresentDays, 0);
  assert.equal(status().pairedPresentDays, 1);
  assert.equal(status().pairs[0].firstPresentCaptureAt, timely);
  assert.equal(status().authorizesChange, false);
  const ranked = summarizeLocalVxn({ ...f, asOf: checkAt, fundReceipts, rankInput: {
    market: [{ date: "2026-11-27" }, { date: "2026-11-30" }], calendar: { from: "2024-04-02", through: "2026-11-30", closedDates: [] }
  } });
  assert.equal(ranked.pairedPresentDays, 1);
  assert.equal(ranked.rank.rankedDays, 0);
  assert.equal(ranked.rank.details[0].status, "insufficient_ndx_warmup");
});
