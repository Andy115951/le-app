const assert = require("node:assert/strict");
const test = require("node:test");
const { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { digest } = require("../lib/top-up-forward");
const { captureForwardArchive } = require("../scripts/study-top-up-forward-archive");

const synthetic = "observation_date,NASDAQ100\n1986-01-02,100\n2026-11-25,103\n";
const asOf = new Date("2026-11-27T20:59:59Z");

function fixtures(t) {
  const base = mkdtempSync(join(tmpdir(), "ndx-forward-entry-test-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const csvPath = join(base, "prices.csv");
  writeFileSync(csvPath, synthetic);
  const calendarPath = join(base, "cal.json");
  writeFileSync(calendarPath, '{"verifiedThrough":"2027-12-31","closedDates":[]}');
  const directory = join(base, "forward-evidence");
  const journalPath = join(base, "journal.json");
  const stage = (csv, calendar, previous) => {
    const through = "2026-11-25";
    const journalBytes = Buffer.from(JSON.stringify({ protocolSha256: "test-v1",
      captures: [{ through, hash: "test-capture", capturedAt: asOf.toISOString() }] }));
    return { journalBytes, report: {
      status: "captured", through, validationSessions: 0,
      inputSha256: { csv: digest(readFileSync(csv)), calendar: digest(readFileSync(calendar)) },
      v1: { protocolSha256: "test-v1", appendedCapture: !previous },
      v2: { protocolSha256: "test-v2", feedCaptureSha256: "test-capture" } } };
  };
  return { csvPath, calendarPath, directory, journalPath, stage };
}

test("the manual capture entry stores the original inputs and validation record with the journal", (t) => {
  const { csvPath, calendarPath, directory, journalPath, stage } = fixtures(t);
  const result = captureForwardArchive({ csvPath, calendarPath, directory, journalPath, stage });

  const csvSha = digest(readFileSync(csvPath));
  const calendarSha = digest(readFileSync(calendarPath));
  assert.equal(result.inputSha256.csv, csvSha);
  assert.deepEqual(readFileSync(join(directory, "inputs", csvSha + ".csv")), readFileSync(csvPath));
  assert.deepEqual(readFileSync(join(directory, "inputs", calendarSha + ".json")), readFileSync(calendarPath));
  assert.equal(readdirSync(join(directory, "validated")).length, 1);
  assert.equal(JSON.parse(readFileSync(journalPath)).captures.length, 1);
});

test("a capture without a trading calendar is refused instead of advancing the journal", (t) => {
  const { csvPath, journalPath } = fixtures(t);
  assert.throws(() => captureForwardArchive({ csvPath, journalPath }), /trading calendar/);
  assert.equal(existsSync(journalPath), false);
});
