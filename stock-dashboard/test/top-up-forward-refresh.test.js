const assert = require("node:assert/strict");
const test = require("node:test");
const { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { digest, parseFredNdxCsv } = require("../lib/top-up-forward");
const { fetchFredCsv, refreshForward, archiveDownloadedForward, recoverForward } = require("../scripts/study-top-up-forward-refresh");

const synthetic = "observation_date,NASDAQ100\n1986-01-02,100\n2026-11-25,103\n";
const asOf = new Date("2026-11-27T20:59:59Z");

function fixtures(t) {
  const directory = mkdtempSync(join(tmpdir(), "ndx-refresh-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const calendarPath = join(directory, "cal.json");
  writeFileSync(calendarPath, '{"verifiedThrough":"2027-12-31","closedDates":[]}');
  const fetcher = async () => new Response(synthetic);
  const journalPath = join(directory, "journal.json");
  const stage = (csv, calendar, previous) => {
    const through = "2026-11-25";
    const journalBytes = previous ?? Buffer.from(JSON.stringify({ protocolSha256: "test-v1",
      captures: [{ through, hash: "test-capture", capturedAt: asOf.toISOString() }] }));
    return { journalBytes, report: {
      status: "awaiting_start", through, validationSessions: 0,
      inputSha256: { csv: digest(readFileSync(csv)), calendar: digest(readFileSync(calendar)) },
      v1: { protocolSha256: "test-v1", appendedCapture: !previous }, v2: { protocolSha256: "test-v2", feedCaptureSha256: "test-capture" }
    } };
  };
  return { directory, calendarPath, journalPath, fetcher, stage, asOf,
    readArchive: () => ({ status: "latest_capture_has_no_archive" }) };
}

test("the loader requests only public NDX history with a fixed origin and no credentials", async () => {
  const csv = await fetchFredCsv("2026-11-26", async (url, options) => {
    assert.equal(url.origin, "https://fred.stlouisfed.org");
    assert.equal(url.searchParams.get("id"), "NASDAQ100");
    assert.equal(url.searchParams.get("cosd"), "1986-01-02");
    assert.equal(url.searchParams.get("coed"), "2026-11-26");
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    return new Response(synthetic);
  });
  assert.equal(csv.toString(), synthetic);
});

test("already-downloaded bytes take the same journal transaction without a second fetch", async (t) => {
  const config = fixtures(t);
  const data = Buffer.from(synthetic), calendar = readFileSync(config.calendarPath);
  const first = archiveDownloadedForward({ ...config, data, calendar });
  const repeat = await refreshForward(config);
  assert.equal(first.archivedEvidenceSha256, repeat.archivedEvidenceSha256);
  assert.equal(first.inputSha256.csv, digest(data));
  assert.deepEqual(readFileSync(join(config.directory, "inputs", digest(data) + ".csv")), data);
  assert.equal(JSON.parse(readFileSync(config.journalPath)).captures.length, 1);
});

test("HTML, excessive responses, errors, truncated histories and unconfirmed future data cannot enter the collector", async () => {
  for (const [body, expected] of [
    ["<h1>No data</h1>", /valid NASDAQ100 CSV/],
    ["x".repeat(2 * 1024 * 1024 + 1), /size limit/],
    ["observation_date,NASDAQ100\n1986-01-03,100\n", /bounded history/],
    [synthetic + "2026-11-27,100\n", /bounded history/]
  ]) {
    await assert.rejects(fetchFredCsv("2026-11-26", async () => new Response(body)), expected);
  }
  await assert.rejects(fetchFredCsv("2026-11-26", async () => new Response("", { status: 503 })), /HTTP 503/);
});

test("repeat refreshes deduplicate raw inputs and records and check the conservative close deadline", async (t) => {
  const options = fixtures(t);
  let requested;
  const first = await refreshForward({ ...options, fetcher: async (url) => {
    requested = url.searchParams.get("coed");
    return new Response(synthetic);
  } });
  const replay = options;
  const next = await refreshForward(replay);
  assert.equal(requested, "2026-11-26");
  assert.equal(first.archivedEvidenceSha256, next.archivedEvidenceSha256);
  assert.equal(readdirSync(join(options.directory, "inputs")).length, 2);
  const records = readdirSync(join(options.directory, "validated"));
  assert.deepEqual(records, [`${first.archivedEvidenceSha256}.json`]);
  const saved = JSON.parse(readFileSync(join(options.directory, "validated", records[0]), "utf8"));
  assert.equal(saved.captureSha256, "test-capture");
  assert.equal(saved.csvSha256, digest(synthetic));
  await assert.rejects(refreshForward({ ...replay, fetcher: async () => new Response(synthetic + "\n") }), /cannot attest/);
  assert.deepEqual(readdirSync(join(options.directory, "validated")), records);
  writeFileSync(join(options.directory, "inputs", saved.csvSha256 + ".csv"), "tampered");
  await assert.rejects(refreshForward(replay), /does not match its content hash/);
});

test("a previously journaled close with no saved record cannot receive a retroactive archive", async (t) => {
  const options = fixtures(t);
  await assert.rejects(refreshForward({ ...options, stage: (...args) => {
    const result = options.stage(...args);
    result.report.v1.appendedCapture = false;
    return result;
  } }), /later fetch cannot attest to earlier evidence/);
  assert.deepEqual(readdirSync(join(options.directory, "validated")), []);
  const next = await refreshForward(options);
  assert.equal(readdirSync(join(options.directory, "validated"))[0], `${next.archivedEvidenceSha256}.json`);
});

test("a failed frozen-protocol run cannot create a validated record", async (t) => {
  const options = fixtures(t);
  await assert.rejects(refreshForward({ ...options, stage: () => { throw new Error("revision"); } }), /revision/);
  assert.equal(readdirSync(join(options.directory, "validated")).length, 0);
  await assert.rejects(refreshForward({ ...options, stage: () => ({ report: { inputSha256: { csv: "unrelated" } } }) }), /did not verify/);
  assert.equal(existsSync(options.journalPath), false);
  assert.equal(readdirSync(join(options.directory, "validated")).length, 0);
});

test("interruption after journal commit recovers the pre-existing record without another download or timestamp", async (t) => {
  const options = fixtures(t);
  await assert.rejects(refreshForward({ ...options, afterJournalCommit: () => { throw new Error("fixture interruption"); } }),
    /fixture interruption/);
  const committed = readFileSync(options.journalPath);
  assert.deepEqual(readdirSync(join(options.directory, "validated")), []);
  const rebuilt = recoverForward(options);
  assert.equal(rebuilt.status, "recovered_original_capture");
  assert.ok(readFileSync(options.journalPath).equals(committed));
  assert.deepEqual(readdirSync(join(options.directory, "validated")), [rebuilt.archivedEvidenceSha256 + ".json"]);
  assert.equal(recoverForward(options).status, "no_pending_refresh");
});

test("changed originals are not repaired or substituted during local recovery", async (t) => {
  const options = fixtures(t);
  await assert.rejects(refreshForward({ ...options, afterJournalCommit: () => { throw new Error("fixture interruption"); } }),
    /fixture interruption/);
  writeFileSync(join(options.directory, "inputs", digest(synthetic) + ".csv"), "changed");
  assert.throws(() => recoverForward(options), /missing or changed original inputs/);
  assert.deepEqual(readdirSync(join(options.directory, "validated")), []);
  assert.equal(existsSync(join(options.directory, ".pending-refresh.json")), true);
});

test("explicit recovery may reclaim a dead refresh lock, but not a live or legacy one", (t) => {
  const options = fixtures(t);
  const { pid, status } = spawnSync(process.execPath, ["-e", ""]);
  assert.equal(status, 0);
  const lock = options.journalPath + ".lock";
  const recover = () => recoverForward({ ...options, reclaimDeadLock: true });
  const mark = (owner) => writeFileSync(lock, JSON.stringify({ kind: "verified-forward-refresh", pid: owner }));
  mark(process.pid);
  assert.throws(recover, /running process/);
  assert.equal(existsSync(lock), true);
  writeFileSync(lock, "");
  assert.throws(recover, /not a recognized refresh lock/);
  assert.equal(existsSync(lock), true);
  mark(pid);
  assert.equal(recover().status, "no_pending_refresh");
  assert.equal(existsSync(lock), false);
});

test("format-only CSV changes reuse the original evidence but changed closes and calendars cannot", async (t) => {
  const options = fixtures(t);
  const original = await refreshForward(options);
  const previous = readFileSync(options.journalPath);
  const readArchive = () => ({ status: "verified_offline_replay", through: original.through,
    recordSha256: original.archivedEvidenceSha256, market: parseFredNdxCsv(synthetic) });
  const format = synthetic.replaceAll("\n", "\r\n");
  const variant = { ...options, readArchive, fetcher: async () => new Response(format) };
  const repeated = await refreshForward(variant);
  assert.notEqual(repeated.inputSha256.csv, original.inputSha256.csv);
  assert.equal(repeated.originalInputsForExistingCapture.csvSha256, original.inputSha256.csv);
  assert.equal(repeated.originalInputsForExistingCapture.capturedAt, asOf.toISOString());
  assert.equal(repeated.archivedEvidenceSha256, original.archivedEvidenceSha256);
  assert.ok(readFileSync(options.journalPath).equals(previous));
  assert.equal(readdirSync(join(options.directory, "validated")).length, 1);
  await assert.rejects(refreshForward({ ...variant, fetcher: async () => new Response(synthetic.replace(",103", ",104")) }),
    /Fetched closes differ/);
  writeFileSync(options.calendarPath, '{"verifiedThrough":"2027-12-31","closedDates":[]}\n');
  await assert.rejects(refreshForward(variant), /different calendar or validation inputs/);
  assert.ok(readFileSync(options.journalPath).equals(previous));
  assert.equal(readdirSync(join(options.directory, "validated")).length, 1);
});
