const assert = require("node:assert/strict");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const test = require("node:test");
const { prepareSouthernNavQueue, useSouthernNavQueue } = require("../lib/qdii-southern-nav-queue");
const { recordWithSources, readSourcePrefix } = require("../lib/qdii-forward-sources");
const { SOURCE: STATUS_SOURCE } = require("../lib/qdii-southern-preflight");
const { ANCHOR, SOURCE } = require("../lib/qdii-southern-nav-check");
const { digest } = require("../lib/top-up-forward");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const asOf = "2026-12-08T02:00:00.000Z";
const shareCode = "021000";
const dates = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-07"];
const priorCloses = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-04"];
const toStamp = (date) => date.replaceAll("-", "");
function bytes(rows) {
  const input = [[ANCHOR.date, ANCHOR.unitNav, ANCHOR.cumulativeNav], ...rows];
  return Buffer.from(JSON.stringify({ code: "ETS-5BP00000", data: {
    startDate: toStamp(ANCHOR.date), endDate: toStamp(input.at(-1)[0]),
    dtlist: input.map(([date]) => toStamp(date)), navList: input.map(([, nav]) => nav),
    navLJList: input.map(([, nav, cumulative]) => cumulative ?? nav)
  } }));
}

function fixture(t, entries = []) {
  const root = mkdtempSync(join(tmpdir(), "southern-nav-queue-fixture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, "ledger");
  const file = join(root, "public-fixture.txt");
  writeFileSync(file, "synthetic public fixture\n");
  for (const [date, kind] of entries) {
    const entry = kind === "closed" ? { date, kind, shareCode } :
      { date, kind, shareCode, cutoffLocal: "14:30", limitCents: 10200, minOrderCents: 100,
        priorCloseDate: priorCloses[dates.indexOf(date)], priorClose: 110.25 };
    const items = [{ file, role: "dealing", url: "https://www.nffund.com/fixture/status" }];
    if (kind === "open") {
      const ndx = join(root, date + ".csv");
      const statusFile = join(root, date + ".status.json");
      const [year, month, day] = date.split("-").map(Number);
      writeFileSync(statusFile, JSON.stringify({ code: "ETS-5BP00000", data: {
        currentDate: year + "\u5e74" + month + "\u6708" + day + "\u65e5",
        fundlist: [{ fundCode: shareCode, sgStatus: 1,
          remark: "\u81ea2026\u5e7411\u670823\u65e5\u8d77\uff0c\u672c\u57fa\u91d1I\u7c7b\u4efd\u989d\u7684\u5927\u989d\u7533\u8d2d\uff08\u542b\u5b9a\u6295\u548c\u8f6c\u6362\u8f6c\u5165\uff09\u9650\u989d\u8c03\u6574\u4e3a102\u5143\u3002" }]
      } }));
      writeFileSync(ndx, "observation_date,NASDAQ100\n" + entry.priorCloseDate + "," + entry.priorClose + "\n");
      items[0] = { file: statusFile, role: "dealing", url: STATUS_SOURCE };
      items.push({ file: ndx, role: "ndx", url: "https://fred.stlouisfed.org/series/NASDAQ100" });
    }
    recordWithSources({ directory, protocol, asOf: date + "T05:00:00.000Z", entry, manifest: { items } });
  }
  return { directory, protocol, asOf };
}

test("before start, or with no strictly captured open day, the queue makes no network request", async (t) => {
  const input = fixture(t);
  const fetcher = async () => assert.fail("No eligible NAV to request");
  const before = await prepareSouthernNavQueue({ ...input, asOf: "2026-11-28T02:00:00.000Z", fetcher });
  assert.equal(before.status, "awaiting_start");
  const after = await prepareSouthernNavQueue({ ...input, fetcher });
  assert.equal(after.status, "availability_gap");
  assert.equal(after.firstAvailabilityGap, dates[0]);
  assert.deepEqual(after.entries, []);
});

test("an unpublished old NAV stops the queue; published NAV does not replace a missing open receipt", async (t) => {
  const input = fixture(t, [[dates[0], "open"], [dates[1], "closed"], [dates[2], "open"], [dates[3], "open"]]);
  const onlyLater = await prepareSouthernNavQueue({ ...input, localNav: bytes([[dates[1], 2.01], [dates[2], 2.02], [dates[3], 2.05]]) });
  assert.equal(onlyLater.waitingForNav, dates[0]);
  assert.equal(onlyLater.firstAvailabilityGap, "2026-12-04");
  assert.equal(onlyLater.draftId, null);
  const partial = await prepareSouthernNavQueue({ ...input, localNav: bytes([[dates[0], 2.01]]) });
  assert.deepEqual(partial.entries.map(({ date }) => date), [dates[0]]);
  assert.equal(partial.waitingForNav, dates[2]);
  assert.equal(readSourcePrefix(input).archivedReceipts, 4);
});

test("a bounded public request creates one reviewable draft, then explicit recording is ordered and idempotent", async (t) => {
  const input = fixture(t, [[dates[0], "open"], [dates[1], "closed"], [dates[2], "open"], [dates[3], "open"]]);
  const localNav = bytes([[dates[0], 2.01], [dates[1], 2.02], [dates[2], 2.03]]);
  const report = await prepareSouthernNavQueue({ ...input, fetcher: async (url, options) => {
    assert.equal(url, SOURCE);
    assert.equal(options.credentials, "omit");
    assert.equal(options.body.get("endDate"), toStamp(dates[2]));
    return new Response(localNav);
  } });
  assert.equal(report.status, "draft_only");
  assert.match(report.draftId, /^[a-f0-9]{64}$/);
  const draft = { ...input, id: report.draftId, clock: () => asOf };
  const review = useSouthernNavQueue(draft);
  assert.deepEqual(review.entries.map(({ date }) => date), [dates[0], dates[2]]);
  assert.equal(readSourcePrefix(input).totalReceipts, 4);
  const saved = useSouthernNavQueue({ ...draft, record: true });
  assert.deepEqual(saved.receipts.map(({ date }) => date), [dates[0], dates[2]]);
  assert.equal(readSourcePrefix(input).archivedReceipts, 6);
  assert.equal(useSouthernNavQueue({ ...draft, record: true }).status, "already_recorded");
});

test("a suspected distribution or correction never silently enters an otherwise valid batch", async (t) => {
  const input = fixture(t, [[dates[0], "open"], [dates[1], "open"]]);
  await assert.rejects(() => prepareSouthernNavQueue({ ...input, localNav: bytes([[dates[0], 2.01, 2.1]]) }),
    /cumulative NAV does not reconcile/);
  const first = await prepareSouthernNavQueue({ ...input, localNav: bytes([[dates[0], 2.01]]) });
  useSouthernNavQueue({ ...input, clock: () => asOf, id: first.draftId, record: true });
  await assert.rejects(() => prepareSouthernNavQueue({ ...input, localNav: bytes([[dates[0], 2.05], [dates[1], 2.08]]) }),
    /preserved Southern NAV receipt differs/);
  assert.equal(readSourcePrefix(input).totalReceipts, 3);
});

test("a verified distribution carries into later batches without reattaching the announcement", async (t) => {
  const input = fixture(t, dates.slice(0, 3).map((date) => [date, "open"]));
  const [first, second, third] = dates;
  const firstNav = join(input.directory, "first-nav-fixture.json");
  const secondNav = join(input.directory, "second-nav-fixture.json");
  const pdf = join(input.directory, "synthetic-cash-notice.pdf");
  const notice = Buffer.from("%PDF-1.7\n% Synthetic notice bytes for tests only\n%%EOF\n");
  const distribution = { date: first, cashPerUnit: 0.02, announcementSha256: digest(notice) };
  const announcement = { role: "distribution", url: "https://www.nffund.com/example.pdf", file: pdf };
  writeFileSync(pdf, notice);
  writeFileSync(firstNav, bytes([[first, 2, 2.02]]));
  recordWithSources({ ...input, entry: { kind: "nav", date: first, shareCode, reinvestedNav: 2.02 },
    manifest: { items: [{ role: "nav", url: SOURCE, file: firstNav }, announcement], distributions: [distribution] } });
  const raw = bytes([[first, 2, 2.02], [second, 2.04, 2.06]]);
  writeFileSync(secondNav, raw);
  assert.throws(() => recordWithSources({ ...input, entry: { kind: "nav", date: second, shareCode, reinvestedNav: 2.0604 },
    manifest: { items: [{ role: "nav", url: SOURCE, file: secondNav }, announcement],
      distributions: [{ ...distribution, cashPerUnit: 0.021 }] } }), /cannot be changed/);
  const next = await prepareSouthernNavQueue({ ...input, localNav: raw });
  assert.equal(next.status, "draft_only");
  assert.deepEqual(next.entries.map(({ date }) => date), [second]);
  assert.ok(Math.abs(next.entries[0].reinvestedNav - 2.0604) < 1e-10);
  const stored = useSouthernNavQueue({ ...input, id: next.draftId, record: true, clock: () => input.asOf });
  assert.equal(stored.receipts[0].artifacts, 1);
  const reopened = readSourcePrefix(input);
  assert.equal(reopened.receipts.at(-1).entry.date, second);
  assert.deepEqual(reopened.southernDistributions, [distribution]);
  await assert.rejects(() => prepareSouthernNavQueue({ ...input,
    localNav: bytes([[first, 2, 2.02], [second, 2.04, 2.06], [third, 2.05, 2.08]]) }), /cumulative NAV does not reconcile/);
});

test("an interrupted manual batch can resume without changing its already recorded entries", async (t) => {
  const input = fixture(t, [[dates[0], "open"], [dates[1], "open"]]);
  const draft = await prepareSouthernNavQueue({ ...input, localNav: bytes([[dates[0], 2.01], [dates[1], 2.08]]) });
  let count = 0;
  assert.throws(() => useSouthernNavQueue({ ...input, id: draft.draftId, record: true, clock: () => {
    if (++count > 1) throw new Error("simulated interruption");
    return asOf;
  } }), /simulated interruption/);
  const resumed = useSouthernNavQueue({ ...input, id: draft.draftId, record: true, clock: () => asOf });
  assert.deepEqual(resumed.alreadyRecorded, [dates[0]]);
  assert.deepEqual(resumed.receipts.map(({ date }) => date), [dates[1]]);
  assert.equal(readSourcePrefix(input).totalReceipts, 4);
});
