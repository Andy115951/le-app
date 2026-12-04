const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const test = require("node:test");
const protocol = require("../research-protocols/qdii-forward-shadow-v1.json");
const { recordWithSources, readSourcePrefix } = require("../lib/qdii-forward-sources");
const { makeReceipt, buildQdiiForwardShadow } = require("../lib/qdii-forward-shadow");

const day = "2026-12-01";
const before = "2026-12-01T05:00:00.000Z";
const after = "2026-12-02T05:00:00.000Z";
const open = { kind: "open", date: day, shareCode: "160213", cutoffLocal: "15:00", netCapacityCents: 5000,
  minOrderCents: 1000, priorCloseDate: "2026-11-30", priorClose: 100 };
const close = { kind: "closed", date: "2026-12-25", shareCode: "160213" };
const nav = { kind: "nav", date: day, shareCode: "160213", reinvestedNav: 1.39 };
const roles = [
  { role: "dealing", url: "https://www.gtfund.com/fixture/dealing", file: "dealing" },
  { role: "ndx", url: "https://www.nasdaq.com/fixture/index", file: "ndx" },
  { role: "nav", url: "https://www.gtfund.com/fixture/nav", file: "nav" }
];

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "qdii-source-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const { role, file } of roles) writeFileSync(join(root, file), `synthetic ${role} source\n`);
  const directory = join(root, "receipts");
  const record = (entry, asOf, items) => recordWithSources({ directory, protocol, asOf, entry,
    manifest: { items }, resolveFile: (name) => join(root, name) });
  return { directory, record, audit: () => readSourcePrefix({ directory, protocol, asOf: after }) };
}

test("source-backed receipts are compatible with frozen replay and deduplicate original bytes", (t) => {
  const { record, audit } = fixture(t);
  const closure = record(close, before, roles.slice(0, 1));
  const first = record(open, before, roles.slice(0, 2));
  record(nav, after, roles.slice(2));
  const result = audit();
  assert.equal(result.archivedReceipts, 3);
  assert.equal(result.distinctArtifacts, 3);
  assert.equal(result.receipts[0].hash, closure.receiptSha256);
  assert.equal(result.receipts[1].hash, first.receiptSha256);
  const scored = buildQdiiForwardShadow({ protocol, receipts: result.receipts, asOf: after,
    market: [{ date: "2026-11-30", adjustedClose: 100 }], marketCalendarThrough: "2027-12-31" });
  assert.equal(scored.validationDealingDays, 1);
});

test("late or missing sources and credential-bearing URLs cannot create a published receipt", (t) => {
  const { record, audit } = fixture(t);
  assert.throws(() => record(open, after, roles.slice(0, 2)), /pre-cutoff/);
  assert.throws(() => record(open, before, roles.slice(0, 1)), /Source roles/);
  assert.throws(() => record(close, before, [{ ...roles[0], url: "https://www.gtfund.com/fixture?token=placeholder" }]), /credential-free/);
  assert.throws(() => record(close, before, [{ ...roles[0], url: "https://other.example/file" }]), /official endpoint/);
  assert.equal(audit().totalReceipts, 0);
});

test("strict report stops before an original receipt without archived evidence", (t) => {
  const { record, audit, directory } = fixture(t);
  const own = makeReceipt({ protocol, receipts: [], entry: open, recordedAt: before });
  mkdirSync(directory);
  writeFileSync(join(directory, "00000001.json"), JSON.stringify(own));
  record(nav, after, roles.slice(2));
  const result = audit();
  assert.equal(result.totalReceipts, 2);
  assert.equal(result.archivedReceipts, 0);
  assert.deepEqual(result.firstUnarchived, { date: day, kind: "open" });
});

test("changed artifact bytes and modified source records are detected", (t) => {
  const { record, audit, directory } = fixture(t);
  const receipt = record(close, before, roles.slice(0, 1));
  const packetFile = join(directory, "source-receipts", receipt.receiptSha256 + ".json");
  const packet = JSON.parse(readFileSync(packetFile));
  writeFileSync(packetFile, JSON.stringify({ ...packet, date: day }));
  assert.throws(() => audit(), /no longer matches/);
  writeFileSync(packetFile, JSON.stringify(packet));
  const object = join(directory, "source-objects", packet.sources[0].sha256);
  writeFileSync(object, "changed public snapshot");
  assert.throws(() => audit(), /has changed/);
});
