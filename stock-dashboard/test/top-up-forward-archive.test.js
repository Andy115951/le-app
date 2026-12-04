const assert = require("node:assert/strict");
const test = require("node:test");
const { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { buildTopUpForward, digest, seriesHash } = require("../lib/top-up-forward");
const { readForwardArchive } = require("../lib/top-up-forward-archive");
const { readVerifiedArchivedCsv, findExactVerifiedArchivedClose } = require("../lib/top-up-fred-outage-archive");
const { auditSavedCaptureInputs } = require("../lib/top-up-capture-lineage-audit");
const frozenFeed = require("../research-protocols/top-up-forward-v1.json");
const frozenDip = require("../research-protocols/top-up-local-forward-v2.json");
const calendarExtension = require("../research-protocols/nasdaq-calendar-extension-2027.json");
const cathay = require("../research-protocols/qdii-forward-shadow-v1.json");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const { recordWithSources } = require("../lib/qdii-forward-sources");
const { snapshotPortableEvidence, verifyPortableEvidence } = require("../lib/top-up-portable-evidence");

const oldMarket = Array.from({ length: 600 }, (_, i) => ({
  date: new Date(Date.parse(frozenFeed.anchor.through) - (599 - i) * 86400000).toISOString().slice(0, 10),
  adjustedClose: 100
})).filter(({ date }) => ![0, 6].includes(new Date(date).getUTCDay()));
const market = [...oldMarket, ...["2026-11-27", "2026-11-30", "2026-12-01"].map((date) => ({ date, adjustedClose: 101 }))];
const feed = { ...frozenFeed, anchor: { ...frozenFeed.anchor, sessions: oldMarket.length, marketSha256: seriesHash(oldMarket) } };
const localDip = { ...frozenDip, feedProtocolSha256: digest(JSON.stringify(feed)) };
const old = buildTopUpForward({ protocol: feed, market: oldMarket, capturedAt: "2026-11-28T07:00:00.000Z", calendarExtension });
const fresh = buildTopUpForward({ protocol: feed, market, capturedAt: "2026-12-02T01:00:00.000Z",
  calendarExtension, journal: old.journal });

function archive(t) {
  const directory = mkdtempSync(join(tmpdir(), "stock-forward-replay-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const name of ["inputs", "validated"]) mkdirSync(join(directory, name));
  function store(data, directoryName, ext) {
    const hash = digest(data), path = join(directory, directoryName, hash + "." + ext);
    writeFileSync(path, data);
    return { hash, path };
  }
  function save(replay, series, changes = {}, extension = calendarExtension) {
    const csv = store("observation_date,NASDAQ100\n" + series.map(({ date, adjustedClose }) => date + "," + adjustedClose).join("\n"),
      "inputs", "csv");
    const cal = store(JSON.stringify(extension), "inputs", "json");
    const record = store(JSON.stringify({ version: 1, source: "https://fred.stlouisfed.org/series/NASDAQ100",
      through: replay.report.through, validationSessions: replay.report.validationSessions,
      csvSha256: csv.hash, calendarSha256: cal.hash, protocolSha256: digest(JSON.stringify(feed)),
      challengerSha256: digest(JSON.stringify(localDip)), captureSha256: replay.journal.captures.at(-1).hash, ...changes }),
    "validated", "json");
    return { csv, cal, record };
  }
  const check = (journal = fresh.journal) => readForwardArchive({ directory, journal, feed, localDip });
  return { save, check, directory, readArchived: (options) => readVerifiedArchivedCsv({ directory, journal: fresh.journal, feed, localDip, ...options }),
    checkHistory: (journal = fresh.journal) =>
    auditSavedCaptureInputs({ directory, journal, feed, localDip, verifiedArchive: check(journal) }) };
}

test("latest offline replay verifies both frozen reports without using the older archive as a substitute", (t) => {
  const { save, check } = archive(t);
  save(old, oldMarket);
  assert.equal(check({ captures: [] }).status, "journal_not_initialized");
  assert.deepEqual(check(), { status: "latest_capture_has_no_archive", through: "2026-12-01" });
  assert.equal(check(old.journal).validationSessions, 0);
  const { record } = save(fresh, market);
  const result = check();
  assert.equal(result.status, "verified_offline_replay");
  assert.equal(result.validationSessions, 1);
  assert.equal(result.recordSha256, record.hash);
  assert.deepEqual(result.market, market);
});

test("tampered bytes and a missing calendar fail replay even when the journal still exists", (t) => {
  const { save, check } = archive(t);
  const { csv, cal } = save(fresh, market);
  unlinkSync(cal.path);
  assert.throws(check, /trading calendar is missing/);
  writeFileSync(csv.path, "changed history");
  assert.throws(check, /FRED CSV does not match/);
});

test("a valid file hash does not prove a record points to the correct capture or count", (t) => {
  const { save, check } = archive(t);
  const bad = save(fresh, market, { captureSha256: old.journal.captures.at(-1).hash });
  assert.throws(check, /does not belong/);
  unlinkSync(bad.record.path);
  save(fresh, market, { validationSessions: 2 });
  assert.throws(check, /do not reproduce/);
});

test("the outage reader reuses only the latest verified original CSV within the requested bounds", (t) => {
  const { save, readArchived } = archive(t);
  save(old, oldMarket);
  const options = { asOf: "2026-12-02T01:00:00.000Z", through: "2026-12-01" };
  assert.throws(() => readArchived(options), /No eligible source-verified prior archive/);
  const { csv } = save(fresh, market);
  assert.deepEqual(readArchived(options), readFileSync(csv.path));
  assert.throws(() => readArchived({ ...options, through: "2026-11-30" }), /No eligible/);
  assert.throws(() => readArchived({ ...options, asOf: "2026-12-02T00:59:59.000Z" }), /No eligible/);
  writeFileSync(csv.path, "invalid");
  assert.throws(() => readArchived(options), /FRED CSV does not match/);
});

test("the preferred archive must match the exact session and predate packet collection", (t) => {
  const { directory, save } = archive(t);
  const { csv, record } = save(fresh, market);
  const args = { directory, journal: fresh.journal, feed, localDip, asOf: "2026-12-02T06:00:00.000Z", through: "2026-12-01" };
  assert.deepEqual(findExactVerifiedArchivedClose(args), { bytes: readFileSync(csv.path), through: args.through,
    capturedAt: "2026-12-02T01:00:00.000Z", archivedEvidenceSha256: record.hash });
  assert.equal(findExactVerifiedArchivedClose({ ...args, through: "2026-12-02" }), null);
  assert.equal(findExactVerifiedArchivedClose({ ...args, through: "2026-11-30" }), null);
  assert.equal(findExactVerifiedArchivedClose({ ...args, journal: null }), null);
  assert.equal(findExactVerifiedArchivedClose({ ...args, asOf: "2026-12-02T00:59:59.000Z" }), null);
  writeFileSync(csv.path, "changed history");
  assert.throws(() => findExactVerifiedArchivedClose(args), /FRED CSV does not match/);
});

test("a newer snapshot does not prove that the older capture's original source bytes are saved", (t) => {
  const { save, check, checkHistory } = archive(t);
  save(fresh, market);
  assert.deepEqual(checkHistory().map(({ status }) => status), ["no_archive", "verified_saved_inputs"]);
  const earlier = save(old, oldMarket);
  assert.deepEqual(checkHistory().map(({ status }) => status), ["verified_saved_inputs", "verified_saved_inputs"]);
  unlinkSync(earlier.csv.path);
  assert.equal(check().status, "verified_offline_replay");
  assert.deepEqual(checkHistory().map(({ status }) => status), ["archive_unusable", "verified_saved_inputs"]);
});

test("a historical manifest that points to later source bytes is not a historical witness", (t) => {
  const { save, checkHistory } = archive(t);
  const later = save(fresh, market);
  save(old, oldMarket, { csvSha256: later.csv.hash });
  assert.deepEqual(checkHistory().map(({ status }) => status), ["archive_unusable", "verified_saved_inputs"]);
});

test("a historical capture must retain a well-formed calendar that agrees through its captured close", (t) => {
  const { save, checkHistory } = archive(t);
  const futureDates = [];
  for (let t = Date.parse("2026-12-02"); t <= Date.parse("2027-01-05"); t += 86_400_000) {
    const date = new Date(t).toISOString().slice(0, 10);
    if (![0, 6].includes(new Date(t).getUTCDay()) && date !== "2026-12-25" && date !== "2027-01-01") futureDates.push(date);
  }
  const throughJan4 = [...market, ...futureDates.slice(0, -1).map((date) => ({ date, adjustedClose: 102 }))];
  const jan4 = buildTopUpForward({ protocol: feed, market: throughJan4, capturedAt: "2027-01-05T01:00:00.000Z",
    calendarExtension, journal: fresh.journal });
  const throughJan5 = [...throughJan4, { date: "2027-01-05", adjustedClose: 103 }];
  const jan5 = buildTopUpForward({ protocol: feed, market: throughJan5, capturedAt: "2027-01-06T01:00:00.000Z",
    calendarExtension, journal: jan4.journal });
  save(jan5, throughJan5);
  save(old, oldMarket, {}, { ...calendarExtension, closedDates: [] });
  save(fresh, market, {}, { ...calendarExtension, closedDates: ["2027-01-01", "2027-01-01"] });
  save(jan4, throughJan4, {}, { ...calendarExtension, closedDates: [] });
  assert.deepEqual(checkHistory(jan5.journal).map(({ status }) => status),
    ["verified_saved_inputs", "archive_unusable", "archive_unusable", "verified_saved_inputs"]);
  save(jan4, throughJan4, {}, { ...calendarExtension, closedDates: ["2027-01-01"] });
  const checked = checkHistory(jan5.journal)[2];
  assert.equal(checked.status, "verified_saved_inputs");
  assert.equal(checked.unusableRecords, 1);
});

function portableFixture(t) {
  const root = mkdtempSync(join(tmpdir(), "stock-portable-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "source");
  mkdirSync(source);
  const { save, directory } = archive(t);
  const first = save(old, oldMarket);
  save(fresh, market);
  renameSync(directory, join(source, "forward-evidence"));
  writeFileSync(join(source, "top-up-forward-v1.journal.json"), JSON.stringify(fresh.journal));
  const issuer = join(root, "fictional-closure.pdf");
  writeFileSync(issuer, "%PDF-1.7\n% Fictional issuer fixture only\n%%EOF\n");
  recordWithSources({ directory: join(source, southern.id), protocol: southern, asOf: "2026-11-30T06:00:00.000Z",
    entry: { kind: "closed", date: "2026-12-24", shareCode: "021000" },
    manifest: { items: [{ role: "dealing", url: "https://www.nffund.com/fixture.pdf", file: issuer }] } });
  const cathayDirectory = "qdii-forward-shadow-v1";
  recordWithSources({ directory: join(source, cathayDirectory), protocol: cathay, asOf: "2026-11-30T06:00:00.000Z",
    entry: { kind: "closed", date: "2026-12-24", shareCode: cathay.shareCode },
    manifest: { items: [{ role: "dealing", url: "https://www.gtfund.com/fixture.pdf", file: issuer }] } });
  writeFileSync(join(source, ".env.local"), "DUMMY_ONLY=not-a-real-key");
  return { source, destination: join(root, "copy"),
    firstCsv: join("forward-evidence", "inputs", first.csv.hash + ".csv"),
    config: { feed, localDip, cohorts: [{ protocol: cathay, directoryName: cathayDirectory },
      { protocol: southern, directoryName: southern.id }], asOf: "2026-12-02T01:01:00.000Z" } };
}

test("a portable copy verifies both original market captures and the separately hashed fund receipt without copying unrelated files", (t) => {
  const { source, destination, config, firstCsv } = portableFixture(t);
  const result = snapshotPortableEvidence(source, destination, config);
  assert.equal(result.captureCount, 2);
  assert.deepEqual(result.cohorts.map(({ id, receipts }) => [id, receipts]), [[cathay.id, 1], [southern.id, 1]]);
  assert.ok(!existsSync(join(destination, ".env.local")));
  assert.deepEqual(verifyPortableEvidence(destination, config), result);
  assert.throws(() => snapshotPortableEvidence(source, destination, config), /EEXIST/);
  writeFileSync(join(destination, "unrelated.txt"), "not backed up");
  assert.throws(() => verifyPortableEvidence(destination, config), /Unexpected extra entry/);
  unlinkSync(join(destination, "unrelated.txt"));
  unlinkSync(join(source, firstCsv));
  assert.deepEqual(verifyPortableEvidence(destination, config), result);
  writeFileSync(join(destination, firstCsv), "tampered");
  assert.throws(() => verifyPortableEvidence(destination, config), /content hash/);
});

test("portable snapshots reject linked originals rather than following paths outside the evidence tree", (t) => {
  const { source, destination, config, firstCsv } = portableFixture(t);
  const csv = join(source, firstCsv), original = csv + ".old";
  renameSync(csv, original);
  symlinkSync(original, csv);
  assert.throws(() => snapshotPortableEvidence(source, destination, config), /ELOOP|symbolic link/);
  assert.ok(!existsSync(destination));
});
