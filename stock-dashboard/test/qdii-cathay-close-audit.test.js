const test = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { spawnSync } = require("node:child_process");
const { recordWithSources, readSourcePrefix } = require("../lib/qdii-forward-sources");
const { auditCathayClose, auditCathayArchive, checkCathayInputFiles,
  recordCathayOpenWithCheckedClose } = require("../lib/qdii-cathay-close-audit");
const { FRED_SOURCE, defaultPriorCloseCalendar } = require("../lib/qdii-prior-close");
const { digest } = require("../lib/top-up-forward");
const protocol = require("../research-protocols/qdii-forward-shadow-v1.json");

const entry = { kind: "open", date: "2026-12-01", shareCode: "160213", cutoffLocal: "14:30", netCapacityCents: 5000,
  minOrderCents: 100, priorCloseDate: "2026-11-30", priorClose: 123.5 };
const asOf = "2026-12-01T01:00:00.000Z";
const csv = (date, price) => Buffer.from(`observation_date,NASDAQ100\n${date},${price}\n`);
const captured = { priorCloseDate: entry.priorCloseDate, capturedAt: "2026-11-30T22:30:00.000Z", captureSha256: "a".repeat(64) };
const verifiedCapture = () => ({ ...captured, calendar: defaultPriorCloseCalendar });

test("The original FRED attachment needs the expected completed prior close at the exact value", () => {
  const check = (bytes, recordedAt = asOf, open = entry) => auditCathayClose({ entry: open, recordedAt, bytes });
  assert.equal(check(csv("2026-11-27", 123.5)).status, "attached_close_date_mismatch");
  assert.equal(check(csv("2026-11-30", 123.6)).status, "attached_close_value_mismatch");
  assert.equal(check(csv("2026-11-30", 123.5), "2026-11-30T20:59:59.000Z").status, "awaiting_prior_us_close");
  assert.equal(check(csv("2026-11-30", 123.5), asOf, { ...entry, shareCode: "021000" }).status, "not_a_same_day_open_receipt");
  const match = check(csv("2026-11-30", 123.5));
  assert.equal(match.status, "attached_close_matches_receipt");
  assert.equal(match.verifiesFundAvailability, false);
});

test("The audit catches a mismatched but intact attachment already accepted by the frozen archive", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "cathay-close-synthetic-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const openFile = join(directory, "open.json"), ndx = join(directory, "ndx.csv"), notice = join(directory, "dealing.txt");
  writeFileSync(openFile, JSON.stringify(entry));
  writeFileSync(ndx, csv("2026-11-30", 123.5));
  assert.equal(checkCathayInputFiles({ entryPath: openFile, csvPath: ndx, asOf }).status, "attached_close_matches_receipt");
  assert.equal(checkCathayInputFiles({ entryPath: openFile, csvPath: ndx, asOf: "2026-12-01T06:30:00.000Z" }).status,
    "invalid_or_expired_open_entry");
  writeFileSync(ndx, csv("2026-11-27", 123.5));
  writeFileSync(notice, "Fictional dealing document");
  recordWithSources({ directory, protocol, entry, asOf, manifest: { items: [
    { role: "dealing", file: notice, url: "https://www.gtfund.com/example" },
    { role: "ndx", file: ndx, url: FRED_SOURCE }
  ] } });
  const archive = readSourcePrefix({ directory, protocol, asOf });
  assert.equal(archive.archivedReceipts, 1);
  const result = auditCathayArchive({ archive, directory, protocol, asOf });
  assert.deepEqual(result.firstIssue, { date: entry.date, status: "attached_close_date_mismatch", expectedDate: "2026-11-30" });
  assert.equal(result.createsScore, false);
  assert.equal(result.writesEvidence, false);
});

test("The checked writer archives the exact reviewed bytes with a fresh timestamp and no mutation of the submitted manifest", (t) => {
  const { directory, manifest, ndx } = writeFixture(t);
  const stamps = [asOf, "2026-12-01T01:00:01.000Z", "2026-12-01T01:00:02.000Z"];
  const receipt = recordCathayOpenWithCheckedClose({ directory, protocol, entry, manifest,
    clock: () => stamps.shift(), verifyPriorCapture: verifiedCapture });
  assert.equal(receipt.recordedAt, "2026-12-01T01:00:02.000Z");
  assert.deepEqual(receipt.priorCapture, captured);
  assert.equal(manifest.items[1].sha256, undefined);
  const archived = readSourcePrefix({ directory, protocol, asOf: receipt.recordedAt });
  assert.equal(archived.receipts.length, 1);
  assert.equal(auditCathayArchive({ directory, protocol, archive: archived, asOf: receipt.recordedAt }).firstIssue, null);
  const bytes = readFileSync(ndx);
  assert.deepEqual(readFileSync(join(directory, "source-objects", digest(bytes))), bytes);
});

function writeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), "cathay-write-guard-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ndx = join(root, "ndx.csv"), notice = join(root, "dealing.txt");
  writeFileSync(ndx, csv("2026-11-30", 123.5));
  writeFileSync(notice, "Fictional dealing document");
  return { directory: join(root, "ledger"), ndx, manifest: { items: [
    { role: "dealing", file: notice, url: "https://www.gtfund.com/example" }, { role: "ndx", file: ndx, url: FRED_SOURCE }
  ] } };
}

test("The writer rejects a changed attachment, a mismatching close and a cutoff crossed during verification before any archive write", (t) => {
  const { directory, manifest, ndx } = writeFixture(t);
  const run = (options) => recordCathayOpenWithCheckedClose({ directory, protocol, entry, manifest,
    clock: () => asOf, verifyPriorCapture: verifiedCapture, ...options });
  let reads = 0;
  assert.throws(() => run({ resolveFile: (file) => {
    if (file === ndx && ++reads === 2) writeFileSync(ndx, csv("2026-11-30", 122.9));
    return file;
  } }), /no longer matches its expected hash/);
  assert.equal(existsSync(directory), false);
  assert.throws(() => run({}), /attached_close_value_mismatch/);
  assert.equal(existsSync(directory), false);
  writeFileSync(ndx, csv("2026-11-30", 123.5));
  const times = [asOf, "2026-12-01T06:29:59.000Z", "2026-12-01T06:30:00.000Z"];
  assert.throws(() => run({ clock: () => times.shift() }), /same-day pre-cutoff receipt/);
  const rollback = [asOf, "2026-12-01T01:00:01.000Z", asOf];
  assert.throws(() => run({ clock: () => rollback.shift() }), /clock moved backward/);
  assert.equal(existsSync(directory), false);
});

test("Correct attachment bytes are not enough without an independent prior capture", (t) => {
  const { directory, manifest } = writeFixture(t);
  const options = { directory, protocol, entry, manifest, clock: () => asOf };
  assert.throws(() => recordCathayOpenWithCheckedClose(options), /independent verified market archive/);
  assert.throws(() => recordCathayOpenWithCheckedClose({ ...options, verifyPriorCapture: () =>
    ({ ...verifiedCapture(), capturedAt: "2026-12-01T01:01:00.000Z" }) }), /timely original market capture/);
  assert.equal(existsSync(directory), false);
});

test("The actual sourced Cathay CLI routes an opening through the checked writer", (t) => {
  const { ndx, manifest } = writeFixture(t);
  const root = join(ndx, "..");
  const openFile = join(root, "entry.json"), manifestFile = join(root, "sources.json");
  writeFileSync(openFile, JSON.stringify(entry));
  writeFileSync(manifestFile, JSON.stringify({ ...manifest, items: [manifest.items[0],
    { ...manifest.items[1], url: "https://www.nasdaq.com/" }] }));
  const cli = join(__dirname, "../scripts/study-qdii-shadow-sources.js");
  const result = spawnSync(process.execPath, [cli, "record", openFile, manifestFile], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /exactly one original FRED NASDAQ100 attachment/);
  assert.equal(result.stdout, "");
});
