const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const test = require("node:test");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const { prepareSouthernDailyPacket, fetchSouthernStatus } = require("../lib/qdii-southern-daily-packet");
const { SOURCE } = require("../lib/qdii-southern-preflight");
const { SOURCE: NASDAQ_EOD_SOURCE } = require("../lib/nasdaq-ndx-eod");
const { recordWithSources, readSourcePrefix } = require("../lib/qdii-forward-sources");
const { qdiiReadiness } = require("../lib/top-up-forward-readiness");
const { auditCaptureLineage } = require("../lib/top-up-capture-lineage-audit");
const { useSouthernOpenDraft } = require("../lib/qdii-southern-open-draft");
const { checkReviewWriteEvidence, verifyReviewWriteArchive, reviewRecordingClock } = require("../lib/qdii-review-write-guard");
const { makeReceipt } = require("../lib/qdii-southern-shadow");
const { digest, buildTopUpForward, parseFredNdxCsv, seriesHash } = require("../lib/top-up-forward");
const { buildTopUpLocalForward } = require("../lib/top-up-local-forward");
const { archiveDownloadedForward } = require("../scripts/study-top-up-forward-refresh");
const { findExactVerifiedArchivedClose } = require("../lib/top-up-fred-outage-archive");
const { findObservedNasdaqEod } = require("../lib/top-up-public-observation");
const { capturePublicObservation } = require("../lib/top-up-public-observation-capture");
const { ANCHOR, SOURCE: NAV_SOURCE } = require("../lib/qdii-southern-nav-check");

const day = "2026-12-01";
const remark = "\u81ea2026\u5e7411\u670823\u65e5\u8d77\uff0c\u672c\u57fa\u91d1I\u7c7b\u4efd\u989d\u7684\u5927\u989d\u7533\u8d2d\uff08\u542b\u5b9a\u6295\u548c\u8f6c\u6362\u8f6c\u5165\uff09\u9650\u989d\u8c03\u6574\u4e3a123\u5143\u3002";
const publicStatus = JSON.stringify({ code: "ETS-5BP00000", data: { currentDate: "2026\u5e7412\u67081\u65e5",
  fundlist: [{ fundCode: "021000", sgStatus: 1, remark }] } });
const southernNav = (date, unit, cumulative = unit) => {
  const stamps = [ANCHOR.date, date].map((day) => day.replaceAll("-", ""));
  return JSON.stringify({ code: "ETS-5BP00000", data: { startDate: stamps[0], endDate: stamps[1],
    dtlist: stamps, navList: [ANCHOR.unitNav, unit], navLJList: [ANCHOR.cumulativeNav, cumulative] } });
};

function options(t, times) {
  const ledgerDir = mkdtempSync(join(tmpdir(), "southern-daily-fixture-"));
  t.after(() => rmSync(ledgerDir, { recursive: true, force: true }));
  let index = 0;
  return { ledgerDir, protocol, clock: () => times[index++] ?? times.at(-1),
    feed: { calendar: { closedDates: [] } }, calendarBytes: Buffer.from('{"verifiedThrough":"2027-12-31","closedDates":[]}'),
    review: { shareCode: "021000", channel: "southern-direct-public-model", date: day, cutoffLocal: "15:00",
      minOrderCents: 725, confirmedJointOpen: true },
    localMarket: Buffer.from("observation_date,NASDAQ100\n2026-11-30,130\n"),
    fetcher: async () => new Response(publicStatus),
    verifyMarket: ({ market }) => {
      assert.deepEqual(market, [{ date: "2026-11-30", adjustedClose: 130 }]);
      return { calendarVerifiedThrough: "2027-12-31", waitingForConfirmedCloses: [], through: "2026-11-30" };
    } };
}

test("public status request is read-only, bounded and sends no identity", async () => {
  const raw = await fetchSouthernStatus(async (url, opts) => {
    assert.equal(url, SOURCE);
    assert.equal(opts.method, "POST");
    assert.equal(opts.credentials, "omit");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.body, undefined);
    return new Response(publicStatus);
  });
  assert.equal(raw.toString(), publicStatus);
  await assert.rejects(() => fetchSouthernStatus(async () => new Response("not JSON")), SyntaxError);
});

test("valid raw inputs are preserved; even a valid draft creates no chronological or source receipt", async (t) => {
  const config = options(t, ["2026-12-01T05:00:00.000Z", "2026-12-01T05:05:00.000Z"]);
  const report = await prepareSouthernDailyPacket(config);
  assert.equal(report.status, "draft_only");
  assert.equal(report.statusCheck.candidateOpenEntry.limitCents, 12300);
  assert.equal(readFileSync(report.sourceFilesForReview.dealing.file, "utf8"), publicStatus);
  assert.equal(report.writesReceipt, false);
  assert.equal(report.localMarketFile, true);
  assert.equal(report.openDraftId, null);
  assert.deepEqual(readdirSync(config.ledgerDir), ["daily-public-inputs"]);
  assert.equal(readdirSync(join(config.ledgerDir, "daily-public-inputs")).length, 4);
});

test("evaluation uses capture completion time and never generates an after-cutoff draft", async (t) => {
  const config = options(t, ["2026-12-01T06:59:00.000Z", "2026-12-01T07:00:01.000Z"]);
  const report = await prepareSouthernDailyPacket(config);
  assert.equal(report.status, "past_cutoff");
  assert.equal(report.statusCheck.candidateOpenEntry, null);
  assert.equal(report.writesReceipt, false);
});

test("draft mode rejects stale or partial direct-channel reviews before sending requests or saving files", async (t) => {
  const config = options(t, ["2026-12-01T05:00:00.000Z"]);
  config.saveOpenDraft = true;
  config.fetcher = () => assert.fail("an invalid review must not fetch data");
  for (const edits of [{ date: "2026-11-30" }, { channel: "third-party" }, { shareCode: "000000" },
    { confirmedJointOpen: false }, { minOrderCents: null }, { cutoffLocal: "15:01" }, { cutoffLocal: null }]) {
    await assert.rejects(prepareSouthernDailyPacket({ ...config, review: { ...config.review, ...edits } }), /draft needs the same-day/);
  }
  assert.deepEqual(readdirSync(config.ledgerDir), []);
});

test("an explicit draft cannot start after the declared cutoff or before the prior US close", async (t) => {
  const config = options(t, ["2026-12-01T05:30:00.000Z"]);
  const draft = { ...config, saveOpenDraft: true, fetcher: () => assert.fail("a closed research window must not fetch data") };
  await assert.rejects(prepareSouthernDailyPacket({ ...draft, review: { ...config.review, cutoffLocal: "13:30" } }), /cutoff has passed/);
  await assert.rejects(prepareSouthernDailyPacket({ ...draft, clock: () => "2026-11-30T20:59:00.000Z" }), /prior US session has closed/);
  assert.deepEqual(readdirSync(config.ledgerDir), []);
});

test("an unverified receipt prefix blocks explicit draft collection and never exposes a candidate", async (t) => {
  const time = "2026-12-01T05:00:00.000Z";
  const config = options(t, [time]);
  const entry = { kind: "closed", date: day, shareCode: protocol.shareCode };
  const unverified = makeReceipt({ protocol, receipts: [], entry, recordedAt: time });
  writeFileSync(join(config.ledgerDir, "00000001.json"), JSON.stringify(unverified));
  await assert.rejects(prepareSouthernDailyPacket({ ...config, saveOpenDraft: true,
    fetcher: () => assert.fail("an incomplete archive must not start a draft download") }), /source_archive_incomplete/);
  assert.deepEqual(readdirSync(config.ledgerDir), ["00000001.json"]);
  const reference = await prepareSouthernDailyPacket(config);
  assert.equal(reference.status, "source_archive_incomplete");
  assert.equal(reference.statusCheck.candidateOpenEntry, null);
  assert.equal(reference.candidateOpenSources, null);
  assert.equal(reference.openDraftId, null);
  assert.deepEqual(reference.firstUnarchived, { date: day, kind: "closed" });
});

test("draft collection detects an existing or concurrently recorded open before offering another draft", async (t) => {
  const config = options(t, ["2026-12-01T05:00:00.000Z"]);
  const report = await prepareSouthernDailyPacket(config);
  let read = 0;
  const fresh = await prepareSouthernDailyPacket({ ...config, saveOpenDraft: true,
    clock: () => read++ ? "2026-12-01T05:10:00.000Z" : "2026-12-01T05:05:00.000Z",
    fetcher: async () => {
      recordWithSources({ directory: config.ledgerDir, protocol, asOf: "2026-12-01T05:07:00.000Z",
        entry: report.statusCheck.candidateOpenEntry, manifest: report.candidateOpenSources });
      return new Response(publicStatus);
    } });
  assert.equal(fresh.status, "availability_already_recorded");
  assert.equal(fresh.statusCheck.candidateOpenEntry, null);
  assert.equal(fresh.openDraftId, null);
  assert.equal(fresh.candidateOpenSources, null);
  assert.equal(fresh.writesReceipt, false);
  await assert.rejects(prepareSouthernDailyPacket({ ...config, saveOpenDraft: true, clock: () => "2026-12-01T05:11:00.000Z",
    fetcher: () => assert.fail("an already recorded date must not start a draft download") }), /availability_already_recorded/);
  assert.ok(!readdirSync(config.ledgerDir).includes("open-drafts"));
});

function freshFredOptions(t, times) {
  const config = options(t, times);
  const raw = Buffer.from("observation_date,NASDAQ100\n1986-01-02,90\n2026-11-30,130\n");
  const requests = [];
  return { ...config, localMarket: undefined, raw, requests, saveOpenDraft: true,
    fetcher: async (url) => {
      requests.push(String(url));
      return new Response(url === SOURCE ? publicStatus : raw);
    },
    verifyMarket: ({ market, capturedAt }) => {
      assert.equal(market.at(-1).date, "2026-11-30");
      assert.ok(capturedAt);
      return { calendarVerifiedThrough: "2027-12-31", waitingForConfirmedCloses: [], through: "2026-11-30" };
    },
    archiveFreshMarket: ({ data, calendar }) => {
      assert.deepEqual(data, raw);
      assert.equal(calendar, config.calendarBytes);
      return { inputSha256: { csv: digest(data), calendar: digest(calendar) }, through: "2026-11-30",
        archivedEvidenceSha256: "f".repeat(64), v1: { appendedCapture: true } };
    } };
}

test("one fresh FRED download is archived before saving a draft, not before source validation", async (t) => {
  const config = freshFredOptions(t, ["2026-12-01T05:00:00.000Z", "2026-12-01T05:05:00.000Z", "2026-12-01T05:06:00.000Z"]);
  const report = await prepareSouthernDailyPacket(config);
  assert.equal(config.requests.length, 2);
  assert.equal(config.requests.filter((url) => url.startsWith("https://fred.stlouisfed.org/")).length, 1);
  assert.equal(report.capturedAt, "2026-12-01T05:06:00.000Z");
  assert.equal(report.marketArchive.status, "market_archive_appended");
  assert.equal(report.status, "draft_only");
  assert.ok(report.openDraftId);
  assert.equal(readSourcePrefix({ directory: config.ledgerDir, protocol, asOf: report.capturedAt }).totalReceipts, 0);
  await assert.rejects(prepareSouthernDailyPacket({ ...config, localMarket: config.raw }), /Only archive a fresh FRED/);
  const already = await prepareSouthernDailyPacket({ ...config, archiveFreshMarket: (args) =>
    ({ ...config.archiveFreshMarket(args), v1: { appendedCapture: false } }) });
  assert.equal(already.marketArchive.status, "market_archive_already_verified");
});

test("a mismatched archive or cutoff reached during archive storage does not issue an open draft", async (t) => {
  const config = freshFredOptions(t, ["2026-12-01T06:57:00.000Z", "2026-12-01T06:58:00.000Z", "2026-12-01T07:00:00.000Z"]);
  const late = await prepareSouthernDailyPacket(config);
  assert.equal(late.marketArchive.status, "market_archive_appended");
  assert.equal(late.status, "past_cutoff");
  assert.equal(late.openDraftId, null);
  const wrong = freshFredOptions(t, ["2026-12-01T05:00:00.000Z"]);
  await assert.rejects(prepareSouthernDailyPacket({ ...wrong, archiveFreshMarket: (args) =>
    ({ ...wrong.archiveFreshMarket(args), through: "2026-11-27" }) }), /did not match today's downloaded FRED/);
  assert.ok(!readdirSync(wrong.ledgerDir).includes("open-drafts"));
});

test("a receipt recorded during market storage suppresses the draft without invalidating the saved market", async (t) => {
  const start = "2026-12-01T05:00:00.000Z";
  const config = freshFredOptions(t, [start, "2026-12-01T05:03:00.000Z", "2026-12-01T05:05:00.000Z"]);
  const reference = await prepareSouthernDailyPacket({ ...config, clock: () => start,
    archiveFreshMarket: undefined, saveOpenDraft: false });
  const report = await prepareSouthernDailyPacket({ ...config, archiveFreshMarket: async (args) => {
    const savedMarket = config.archiveFreshMarket(args);
    recordWithSources({ directory: config.ledgerDir, protocol, asOf: "2026-12-01T05:04:00.000Z",
      entry: reference.statusCheck.candidateOpenEntry, manifest: reference.candidateOpenSources });
    return savedMarket;
  } });
  assert.equal(report.marketArchive.status, "market_archive_appended");
  assert.equal(report.status, "availability_already_recorded");
  assert.equal(report.openDraftId, null);
  assert.equal(report.statusCheck.candidateOpenEntry, null);
  assert.equal(readSourcePrefix({ directory: config.ledgerDir, protocol, asOf: report.capturedAt }).totalReceipts, 1);
});

test("the preferred path downloads and archives fresh FRED when no exact archive exists", async (t) => {
  const config = freshFredOptions(t, ["2026-12-01T05:00:00.000Z", "2026-12-01T05:05:00.000Z", "2026-12-01T05:06:00.000Z"]);
  const result = await prepareSouthernDailyPacket({ ...config, findCurrentMarket: (bounds) => {
    assert.deepEqual(bounds, { asOf: "2026-12-01T05:00:00.000Z", through: "2026-11-30" });
    return null;
  } });
  assert.equal(result.marketArchive.status, "market_archive_appended");
  assert.equal(config.requests.length, 2);
  assert.ok(result.openDraftId);
});

test("a prior NAV request does not block today's cutoff-sensitive draft or manual receipt", async (t) => {
  const config = options(t, ["2026-12-01T06:58:00.000Z", "2026-12-01T06:59:00.000Z"]);
  const urls = [];
  const report = await prepareSouthernDailyPacket({ ...config, navDate: "2026-11-27", saveOpenDraft: true,
    fetcher: async (url) => {
      urls.push(url);
      if (url === NAV_SOURCE) throw new Error("Synthetic stale NAV service");
      return new Response(publicStatus);
    } });
  assert.deepEqual(urls, [SOURCE]);
  assert.equal(report.status, "draft_only");
  assert.equal(report.navStatus, "deferred_for_open_evidence");
  assert.equal(report.navCheck.candidateNavEntry, null);
  assert.equal(report.inputs.navSha256, null);
  const asOf = "2026-12-01T06:59:10.000Z", directory = config.ledgerDir;
  const input = { directory, protocol, id: report.openDraftId, asOf, clock: () => asOf };
  assert.equal(readSourcePrefix({ directory, protocol, asOf }).totalReceipts, 0);
  assert.equal(useSouthernOpenDraft(input).status, "review_before_recording");
  assert.equal(useSouthernOpenDraft({ ...input, record: true }).kind, "open");
  assert.equal(readSourcePrefix({ directory, protocol, asOf }).archivedReceipts, 1);
});

test("a pending prior close also keeps the review path free of NAV fetches", async (t) => {
  const config = options(t, ["2026-12-01T05:00:00.000Z"]);
  const report = await prepareSouthernDailyPacket({ ...config, navDate: "2026-11-27", saveOpenDraft: true,
    fetcher: async (url) => { assert.equal(url, SOURCE); return new Response(publicStatus); },
    verifyMarket: () => ({ calendarVerifiedThrough: "2027-12-31", waitingForConfirmedCloses: ["2026-11-30"], through: "2026-11-27" }) });
  assert.equal(report.status, "needs_verified_inputs");
  assert.equal(report.navStatus, "deferred_for_open_evidence");
  assert.equal(report.openDraftId, null);
});

test("after the cutoff the prior NAV remains reviewable but cannot create an open draft", async (t) => {
  const config = options(t, ["2026-12-01T06:59:00.000Z", "2026-12-01T07:00:00.000Z", "2026-12-01T07:01:00.000Z"]);
  const urls = [], navDate = "2026-11-27";
  const report = await prepareSouthernDailyPacket({ ...config, navDate, saveOpenDraft: true,
    fetcher: async (url) => {
      urls.push(url);
      return new Response(url === NAV_SOURCE ? southernNav(navDate, 2) : publicStatus);
    } });
  assert.deepEqual(urls, [SOURCE, NAV_SOURCE]);
  assert.equal(report.capturedAt, "2026-12-01T07:01:00.000Z");
  assert.equal(report.status, "past_cutoff");
  assert.equal(report.openDraftId, null);
  assert.equal(report.navStatus, "historical_reference_only");
  assert.equal(readFileSync(report.sourceFilesForReview.nav.file, "utf8"), southernNav(navDate, 2));
});

test("an incomplete prior index feed stores references but does not provide an open draft", async (t) => {
  const config = options(t, ["2026-12-01T05:00:00.000Z", "2026-12-01T05:05:00.000Z"]);
  const report = await prepareSouthernDailyPacket({ ...config, verifyMarket: () => ({
    calendarVerifiedThrough: "2027-12-31", waitingForConfirmedCloses: ["2026-11-30"], through: "2026-11-27"
  }) });
  assert.ok(report.statusCheck.gaps.includes("prior_official_close_not_verified"));
  assert.equal(report.statusCheck.candidateOpenEntry, null);
});

test("the direct Southern writer refuses early, stale or mismatched FRED records before storage", async (t) => {
  const config = options(t, ["2026-12-01T05:00:00.000Z"]);
  const report = await prepareSouthernDailyPacket(config);
  const evidence = { directory: config.ledgerDir, protocol, asOf: report.capturedAt,
    entry: report.statusCheck.candidateOpenEntry, manifest: report.candidateOpenSources };
  assert.throws(() => recordWithSources({ ...evidence, asOf: "2026-11-30T20:59:00.000Z" }), /expected completed Nasdaq close/);
  assert.throws(() => recordWithSources({ ...evidence, entry: { ...evidence.entry, priorCloseDate: "2026-11-27" } }),
    /expected completed Nasdaq close/);
  assert.throws(() => recordWithSources({ ...evidence, entry: { ...evidence.entry, priorClose: 131 } }), /FRED source does not match/);
  assert.equal(readSourcePrefix({ directory: config.ledgerDir, protocol, asOf: evidence.asOf }).archivedReceipts, 0);
  assert.equal(recordWithSources(evidence).date, day);
});

test("strict review write clocks reject an otherwise usable saved draft before any receipt is published", async (t) => {
  const now = "2026-12-01T05:15:00.000Z";
  const config = options(t, [now]);
  const report = await prepareSouthernDailyPacket({ ...config, saveOpenDraft: true });
  const args = { directory: config.ledgerDir, protocol, asOf: now, id: report.openDraftId, record: true };
  const { entry } = useSouthernOpenDraft({ ...args, record: false });
  const evidence = { entry, start: protocol.start, recordedAt: now,
    calendar: { calendarVerifiedThrough: "2027-12-31", closedDates: [] }, earlierGaps: [],
    market: [{ date: entry.priorCloseDate, adjustedClose: entry.priorClose }] };
  const clock = (status) => reviewRecordingClock({ entry, start: protocol.start, clock: () => now,
    verify: () => checkReviewWriteEvidence({ ...evidence,
      captureHistory: [{ status, through: entry.priorCloseDate, capturedAt: now, captureSha256: "1".repeat(64) }] }) });
  assert.throws(() => useSouthernOpenDraft({ ...args, clock: clock("no_archive") }), /original market capture/);
  assert.equal(readSourcePrefix({ directory: config.ledgerDir, protocol, asOf: now }).archivedReceipts, 0);
  assert.equal(useSouthernOpenDraft({ ...args, clock: clock("verified_saved_inputs") }).date, day);
  assert.equal(readSourcePrefix({ directory: config.ledgerDir, protocol, asOf: now }).archivedReceipts, 1);
});

test("first-day rehearsal joins the FRED archive, strict draft inspection, receipt and later NAV in isolation", async (t) => {
  const base = options(t, ["2026-12-01T05:00:00.000Z", "2026-12-01T05:01:00.000Z", "2026-12-01T05:02:00.000Z"]);
  const directory = join(base.ledgerDir, "market"), journalPath = join(directory, "journal.json");
  const ledgerDir = join(base.ledgerDir, "fund");
  const frozenFeed = require("../research-protocols/top-up-forward-v1.json");
  const anchor = [{ date: "1986-01-02", adjustedClose: 100 }, ...Array.from({ length: 400 }, (_, i) => ({
    date: new Date(Date.parse(frozenFeed.anchor.through) - (399 - i) * 86_400_000).toISOString().slice(0, 10), adjustedClose: 100
  })).filter(({ date }) => ![0, 6].includes(new Date(date).getUTCDay()))];
  const feed = { ...frozenFeed, anchor: { ...frozenFeed.anchor, sessions: anchor.length, marketSha256: seriesHash(anchor) } };
  const localDip = { ...require("../research-protocols/top-up-local-forward-v2.json"), feedProtocolSha256: digest(JSON.stringify(feed)) };
  const market = [...anchor, { date: "2026-11-27", adjustedClose: 105 }, { date: "2026-11-30", adjustedClose: 103 }];
  const csv = Buffer.from("observation_date,NASDAQ100\n" + market.map(({ date, adjustedClose }) => date + "," + adjustedClose).join("\n"));
  const calendarBytes = Buffer.from(JSON.stringify(require("../research-protocols/nasdaq-calendar-extension-2027.json")));
  const readJournal = () => JSON.parse(readFileSync(journalPath, "utf8"));
  const capturedAt = "2026-12-01T05:01:30.000Z";
  const stage = (csvPath, calendarPath) => {
    const input = readFileSync(csvPath), calendar = readFileSync(calendarPath);
    const args = { market: parseFredNdxCsv(input.toString("utf8")), calendarExtension: JSON.parse(calendar), capturedAt };
    const { journal, report: v1 } = buildTopUpForward({ ...args, protocol: feed });
    const v2 = buildTopUpLocalForward({ ...args, protocol: localDip, feedProtocol: feed, feedJournal: journal });
    return { journalBytes: Buffer.from(JSON.stringify(journal)), report: {
      inputSha256: { csv: digest(input), calendar: digest(calendar) },
      through: v1.through, validationSessions: v1.validationSessions, v1: { ...v1, appendedCapture: true }, v2
    } };
  };
  const packet = await prepareSouthernDailyPacket({ ...base, ledgerDir, feed, calendarBytes, localMarket: undefined,
    verifyMarket: undefined, saveOpenDraft: true,
    fetcher: async (url) => new Response(url === SOURCE ? publicStatus : csv),
    archiveFreshMarket: (input) => archiveDownloadedForward({ ...input, directory, journalPath, stage }) });
  assert.equal(packet.marketArchive.status, "market_archive_appended");
  const journalBeforeReuse = readFileSync(journalPath);
  const findCurrentMarket = (bounds) => findExactVerifiedArchivedClose({ ...bounds, directory, journal: readJournal(), feed, localDip });
  let now = "2026-12-01T06:20:00.000Z";
  const reuse = { ...base, ledgerDir, feed, calendarBytes, localMarket: undefined, verifyMarket: undefined,
    saveOpenDraft: true, clock: () => now, findCurrentMarket,
    fetcher: async (url) => {
      assert.equal(url, SOURCE, "a current verified archive needs no FRED or Nasdaq network request");
      return new Response(publicStatus);
    }, archiveFreshMarket: () => assert.fail("do not rewrite the archive when reusing a saved capture") };
  const reused = await prepareSouthernDailyPacket(reuse);
  assert.deepEqual(reused.marketArchive, { status: "market_archive_reused_original_capture",
    through: "2026-11-30", capturedAt, archivedEvidenceSha256: packet.marketArchive.archivedEvidenceSha256 });
  assert.deepEqual(readFileSync(journalPath), journalBeforeReuse);
  now = "2026-12-01T06:59:59.000Z";
  const late = await prepareSouthernDailyPacket({ ...reuse, fetcher: async () => {
    now = "2026-12-01T07:00:00.000Z";
    return new Response(publicStatus);
  } });
  assert.equal(late.status, "past_cutoff");
  assert.equal(late.openDraftId, null);
  const asOf = "2026-12-01T06:30:00.000Z";
  const opts = { directory: ledgerDir, protocol, asOf, id: reused.openDraftId };
  const { entry } = useSouthernOpenDraft(opts);
  const verify = (recordedAt) => verifyReviewWriteArchive({ entry, start: protocol.start, recordedAt, directory,
    feed, localDip, journal: readJournal() });
  const witness = verify(asOf);
  assert.equal(witness.captureSha256, readJournal().captures[0].hash);
  assert.equal(witness.capturedAt, capturedAt);
  assert.equal(readSourcePrefix({ directory: ledgerDir, protocol, asOf }).totalReceipts, 0);
  const record = (times) => useSouthernOpenDraft({ ...opts, record: true,
    clock: reviewRecordingClock({ entry, start: protocol.start, verify, clock: () => times.shift() }) });
  assert.throws(() => record(["2026-12-01T06:59:59.000Z", "2026-12-01T07:00:00.000Z"]), /before the checked Shanghai cutoff/);
  assert.equal(readSourcePrefix({ directory: ledgerDir, protocol, asOf }).totalReceipts, 0);
  record([asOf, asOf]);
  const valuationTime = "2026-12-02T05:00:00.000Z";
  const readiness = () => qdiiReadiness({ protocol, asOf: valuationTime, market,
    checked: { calendarVerifiedThrough: "2027-12-31", waitingForConfirmedCloses: [] },
    archive: readSourcePrefix({ directory: ledgerDir, protocol, asOf: valuationTime }) });
  assert.equal(readiness().validationDealingDays, 0);
  assert.equal(readiness().firstMissingForValuation.reason, "awaiting_published_nav");
  const nav = join(base.ledgerDir, "published-nav.json");
  writeFileSync(nav, southernNav(day, 2));
  recordWithSources({ directory: ledgerDir, protocol, asOf: valuationTime,
    entry: { kind: "nav", date: day, shareCode: protocol.shareCode, reinvestedNav: 2 },
    manifest: { items: [{ role: "nav", url: NAV_SOURCE, file: nav }] } });
  assert.equal(readiness().validationDealingDays, 1);
});

test("the direct writer checks the official I-class status, day and amount before publishing", async (t) => {
  const config = options(t, ["2026-12-01T05:00:00.000Z"]);
  const report = await prepareSouthernDailyPacket(config);
  const evidence = { directory: config.ledgerDir, protocol, asOf: report.capturedAt,
    entry: report.statusCheck.candidateOpenEntry, manifest: report.candidateOpenSources };
  const [original, ndx] = evidence.manifest.items;
  assert.throws(() => recordWithSources({ ...evidence, entry: { ...evidence.entry, limitCents: 20000 } }),
    /does not match the same-day official I-class status and quota/);
  assert.throws(() => recordWithSources({ ...evidence,
    manifest: { items: [{ ...original, url: "https://www.nffund.com/example" }, ndx] } }), /official public status response/);
  const variants = [
    [(data) => { data.currentDate = "2026\u5e7411\u670830\u65e5"; }, /does not match the same-day/],
    [(data) => { data.fundlist[0].fundCode = "016452"; }, /exactly one Southern I/],
    [(data) => { data.fundlist[0].sgStatus = 0; }, /does not match the same-day/]
  ];
  for (const [i, [change, error]] of variants.entries()) {
    const status = JSON.parse(publicStatus);
    change(status.data);
    const file = join(config.ledgerDir, "bad-status-" + i + ".json");
    writeFileSync(file, JSON.stringify(status));
    assert.throws(() => recordWithSources({ ...evidence, manifest: { items: [{ ...original, file }, ndx] } }), error);
  }
  assert.equal(readSourcePrefix({ directory: config.ledgerDir, protocol, asOf: evidence.asOf }).totalReceipts, 0);
  assert.equal(recordWithSources(evidence).date, day);
});

test("rereading an intact but mismatched old Southern status receipt fails", async (t) => {
  const config = options(t, ["2026-12-01T05:00:00.000Z"]);
  const report = await prepareSouthernDailyPacket(config);
  const { ledgerDir: directory } = config;
  const asOf = report.capturedAt, entry = report.statusCheck.candidateOpenEntry;
  const saved = recordWithSources({ directory, protocol, asOf, entry, manifest: report.candidateOpenSources });
  const replace = makeReceipt({ protocol, receipts: [], recordedAt: asOf, entry: { ...entry, limitCents: 99999 } });
  const local = join(directory, "source-receipts");
  const packet = JSON.parse(readFileSync(join(local, saved.receiptSha256 + ".json"), "utf8"));
  const { sha256, ...body } = packet;
  body.receiptSha256 = replace.hash;
  writeFileSync(join(directory, "00000001.json"), JSON.stringify(replace));
  writeFileSync(join(local, replace.hash + ".json"), JSON.stringify({ ...body,
    sha256: digest(Buffer.from(JSON.stringify(body) + "\n")) }) + "\n");
  assert.throws(() => readSourcePrefix({ directory, protocol, asOf }), /does not match the same-day official I-class status and quota/);
});

function fallback(t, times) {
  const config = options(t, times);
  const eod = JSON.stringify({ iTotalRecords: 1, iTotalDisplayRecords: 1, aaData: [{
    TimeStamp: "2026-11-30T00:00:00", TradeDate: "2026-11-30T00:00:00", Currency: "USD", Value: 135.1299
  }] });
  const requests = [];
  return { eod, requests, config: { ...config, permitNasdaqEod: true,
    localMarket: Buffer.from("observation_date,NASDAQ100\n2026-11-27,130\n"),
    fetcher: async (url) => {
      requests.push(url);
      return new Response(url === NASDAQ_EOD_SOURCE ? eod : publicStatus);
    },
    verifyMarket: () => ({
      calendarVerifiedThrough: "2027-12-31", waitingForConfirmedCloses: ["2026-11-30"], through: "2026-11-27"
    }) } };
}

test("an explicit outage fallback reuses verified CSV bytes and can request only the missing EOD", async (t) => {
  const { config, eod } = fallback(t, ["2026-12-01T05:00:00.000Z"]);
  const raw = config.localMarket, requests = [];
  const report = await prepareSouthernDailyPacket({ ...config, localMarket: undefined,
    saveOpenDraft: true, archiveFreshMarket: () => { throw new Error("Fallback must never reach FRED archive storage"); },
    readArchivedMarket: (bounds) => {
      assert.deepEqual(bounds, { asOf: "2026-12-01T05:00:00.000Z", through: "2026-11-30" });
      return raw;
    },
    fetcher: async (url) => {
      requests.push(String(url));
      return url === SOURCE ? new Response(publicStatus) :
        url === NASDAQ_EOD_SOURCE ? new Response(eod) : new Response("", { status: 503 });
    }
  });
  assert.equal(requests.length, 3);
  assert.equal(requests.at(-1), NASDAQ_EOD_SOURCE);
  assert.equal(report.marketArchiveUse, "reused_verified_fred_bytes_after_outage_not_new_capture");
  assert.equal(report.marketArchive.status, "not_archived_nasdaq_fallback");
  assert.equal(report.nasdaqEod.status, "draft_pending_fred_reconciliation");
  assert.equal(report.marketThrough, "2026-11-27");
  assert.deepEqual(readFileSync(report.sourceFilesForReview.ndx.file), raw);
  assert.equal(readSourcePrefix({ directory: config.ledgerDir, protocol, asOf: report.capturedAt }).totalReceipts, 0);
});

test("a malformed FRED response cannot be hidden by the archived-history outage path", async (t) => {
  const { config } = fallback(t, ["2026-12-01T05:00:00.000Z"]);
  let reused = false;
  const options = { ...config, localMarket: undefined, readArchivedMarket: () => { reused = true; } };
  await assert.rejects(prepareSouthernDailyPacket({ ...options,
    fetcher: async (url) => new Response(url === SOURCE ? publicStatus : "not CSV") }), /not a valid NASDAQ100 CSV/);
  await assert.rejects(prepareSouthernDailyPacket({ ...options, permitNasdaqEod: false,
    fetcher: async (url) => url === SOURCE ? new Response(publicStatus) : new Response("", { status: 503 }) }), /HTTP 503/);
  assert.equal(reused, false);
  assert.deepEqual(readdirSync(config.ledgerDir), []);
});

test("one missing completed session can archive an EOD draft, but only exact FRED reconciliation can score it", async (t) => {
  const { config, eod, requests } = fallback(t, ["2026-12-01T05:00:00.000Z", "2026-12-01T05:01:00.000Z", "2026-12-01T05:02:00.000Z"]);
  const report = await prepareSouthernDailyPacket(config);
  assert.deepEqual(requests, [SOURCE, NASDAQ_EOD_SOURCE]);
  assert.equal(report.status, "draft_only");
  assert.equal(report.marketThrough, "2026-11-27");
  assert.equal(report.nasdaqEod.status, "draft_pending_fred_reconciliation");
  assert.equal(report.statusCheck.candidateOpenEntry.priorClose, 135.13);
  assert.equal(report.candidateOpenSources.items[1].url, NASDAQ_EOD_SOURCE);
  assert.equal(readFileSync(report.candidateOpenSources.items[1].file, "utf8"), eod);
  assert.equal(readFileSync(report.sourceFilesForReview.ndx.file, "utf8"), config.localMarket.toString());
  const directory = config.ledgerDir, asOf = "2026-12-02T05:00:00.000Z";
  assert.equal(readSourcePrefix({ directory, protocol, asOf }).archivedReceipts, 0);
  const evidence = { directory, protocol, asOf: report.capturedAt, entry: report.statusCheck.candidateOpenEntry,
    manifest: report.candidateOpenSources };
  assert.throws(() => recordWithSources({ ...evidence, entry: { ...evidence.entry, priorClose: 135.14 } }), /does not match/);
  assert.throws(() => recordWithSources({ ...evidence, manifest: { items: [evidence.manifest.items[0],
    { ...evidence.manifest.items[1], url: NASDAQ_EOD_SOURCE + "?test=1" }] } }), /credential-free official endpoint/);
  recordWithSources(evidence);
  const navFile = join(directory, "nav-fixture.json");
  writeFileSync(navFile, southernNav(day, 2));
  recordWithSources({ directory, protocol, asOf, entry: { kind: "nav", date: day, shareCode: "021000", reinvestedNav: 2 },
    manifest: { items: [{ role: "nav", url: NAV_SOURCE, file: navFile }] } });
  const archive = readSourcePrefix({ directory, protocol, asOf });
  assert.deepEqual(archive.nasdaqEodDates, [day]);
  const check = (market, waitingForConfirmedCloses) => qdiiReadiness({ protocol, archive, asOf, market,
    checked: { calendarVerifiedThrough: "2027-12-31", waitingForConfirmedCloses } });
  const pending = check([], ["2026-11-30"]);
  assert.equal(pending.validationDealingDays, 0);
  assert.equal(pending.nasdaqEodReconciliation[0].status, "waiting_for_fred");
  const mismatch = check([{ date: "2026-11-30", adjustedClose: 135.14 }], []);
  assert.equal(mismatch.validationDealingDays, 0);
  assert.equal(mismatch.nasdaqEodReconciliation[0].status, "fred_mismatch");
  const matched = check([{ date: "2026-11-30", adjustedClose: 135.13 }], []);
  assert.equal(matched.validationDealingDays, 1);
  assert.equal(matched.nasdaqEodReconciliation[0].status, "matched");
  const laterCapture = [{ capturedAt: asOf, through: "2026-11-30", status: "verified_saved_inputs" }];
  const inspect = (series) => auditCaptureLineage({ captureHistory: laterCapture, market: series,
    qdiiArchives: [{ protocol, archive }] }).cohorts[0];
  const cases = [[[{ date: "2026-11-27", adjustedClose: 130 }], "waiting_for_fred"],
    [[{ date: "2026-11-30", adjustedClose: 135.14 }], "fred_mismatch"],
    [[{ date: "2026-11-30", adjustedClose: 135.13 }], "matched"]];
  for (const [series, fredStatus] of cases) {
    const cohort = inspect(series);
    assert.equal(cohort.linked, 0);
    assert.equal(cohort.opens[0].status, "no_pre_receipt_capture");
    assert.deepEqual(cohort.opens[0].nasdaqEod, { sourceVerified: true, fredStatus });
  }
});

test("Southern NAV records use reconciled published values and bind declared cash to archived notices", async (t) => {
  const config = options(t, ["2026-12-01T05:00:00.000Z"]);
  const report = await prepareSouthernDailyPacket(config);
  const directory = config.ledgerDir;
  recordWithSources({ directory, protocol, asOf: report.capturedAt, entry: report.statusCheck.candidateOpenEntry,
    manifest: report.candidateOpenSources });
  const asOf = "2026-12-02T05:00:00.000Z";
  const raw = join(directory, "nav-fixture.json"), pdf = join(directory, "synthetic-notice.pdf");
  const nav = { role: "nav", url: NAV_SOURCE, file: raw };
  const entry = { kind: "nav", date: day, shareCode: "021000", reinvestedNav: 2.02 };
  const record = (items, distributions) => recordWithSources({ directory, protocol, asOf, entry,
    manifest: { items, ...(distributions ? { distributions } : {}) } });
  writeFileSync(raw, southernNav(day, 2));
  assert.throws(() => record([nav]), /does not match the published reinvested basis/);
  writeFileSync(raw, southernNav("2026-12-02", 2.02));
  assert.throws(() => record([nav]), /future valuation/);
  writeFileSync(raw, southernNav(day, 2, 2.02));
  assert.throws(() => record([nav]), /cumulative NAV does not reconcile/);

  const fakePdf = Buffer.from("%PDF-1.7\n% Synthetic notice bytes for tests only\n%%EOF\n");
  const declaration = { date: day, cashPerUnit: 0.02, announcementSha256: digest(fakePdf) };
  assert.throws(() => record([nav], [declaration]), /archived issuer announcement/);
  const announcement = { role: "distribution", url: "https://www.nffund.com/example.pdf", file: pdf };
  writeFileSync(pdf, "not an announcement");
  const fakeDeclaration = { ...declaration, announcementSha256: digest("not an announcement") };
  assert.throws(() => record([nav, announcement], [fakeDeclaration]), /official Southern distribution announcement PDF/);
  assert.equal(readSourcePrefix({ directory, protocol, asOf }).totalReceipts, 1);
  writeFileSync(pdf, fakePdf);
  assert.equal(record([nav, announcement], [declaration]).kind, "nav");
  assert.equal(readSourcePrefix({ directory, protocol, asOf }).archivedReceipts, 2);
});

test("the EOD fallback cannot fill multiple gaps or produce a draft after the local cutoff", async (t) => {
  const { config, requests } = fallback(t, ["2026-12-01T06:58:00.000Z", "2026-12-01T06:59:00.000Z", "2026-12-01T07:00:00.000Z"]);
  const multiple = await prepareSouthernDailyPacket({ ...config, clock: () => "2026-12-01T06:58:00.000Z",
    verifyMarket: () => ({ calendarVerifiedThrough: "2027-12-31", waitingForConfirmedCloses: ["2026-11-27", "2026-11-30"],
      through: "2026-11-25" }) });
  assert.deepEqual(requests, [SOURCE]);
  assert.equal(multiple.statusCheck.candidateOpenEntry, null);
  assert.equal(multiple.candidateOpenSources, null);
  const late = await prepareSouthernDailyPacket({ ...config, saveOpenDraft: true });
  assert.equal(late.status, "past_cutoff");
  assert.equal(late.nasdaqEod.status, "reference_only");
  assert.equal(late.statusCheck.candidateOpenEntry, null);
  assert.equal(late.openDraftId, null);
});

test("a same-day public observation avoids a second Nasdaq request without becoming a FRED capture or receipt", async (t) => {
  const { config, eod, requests } = fallback(t, ["2026-12-01T05:00:00.000Z", "2026-12-01T05:01:00.000Z", "2026-12-01T05:02:00.000Z"]);
  const directory = join(config.ledgerDir, "reference");
  const captureTimes = ["2026-12-01T03:00:00.000Z", "2026-12-01T03:01:00.000Z"];
  const observation = await capturePublicObservation({ directory, from: day, clock: () => captureTimes.shift(),
    calendar: { calendarVerifiedThrough: "2027-12-31", closedDates: [] }, loadFred: async () => config.localMarket,
    loadNasdaq: async (date) => ({ bytes: Buffer.from(eod), close: { date, adjustedClose: 135.13 } }),
    loadSouthern: async () => Buffer.from(publicStatus) });
  const reused = (bounds) => findObservedNasdaqEod({ ...bounds, directory });
  const report = await prepareSouthernDailyPacket({ ...config, saveOpenDraft: true, findObservedEod: reused });
  assert.deepEqual(requests, [SOURCE]);
  assert.equal(report.nasdaqEod.status, "draft_pending_fred_reconciliation");
  assert.deepEqual(report.nasdaqEod.retainedPublicObservation, {
    observationSha256: observation.observationSha256, observedAt: observation.observedAt
  });
  assert.equal(report.marketThrough, "2026-11-27");
  assert.equal(report.statusCheck.candidateOpenEntry.priorClose, 135.13);
  assert.equal(readFileSync(report.candidateOpenSources.items[1].file, "utf8"), eod);
  const inspect = useSouthernOpenDraft({ directory: config.ledgerDir, protocol, id: report.openDraftId, asOf: report.capturedAt });
  assert.equal(inspect.source, "nasdaq_eod_pending_fred");
  assert.equal(readSourcePrefix({ directory: config.ledgerDir, protocol, asOf: report.capturedAt }).totalReceipts, 0);
  await assert.rejects(prepareSouthernDailyPacket({ ...config, findObservedEod: reused }), /requires the Nasdaq fallback on a reviewed/);

  const late = fallback(t, ["2026-12-01T06:58:00.000Z", "2026-12-01T06:59:00.000Z", "2026-12-01T07:00:00.000Z"]);
  const expired = await prepareSouthernDailyPacket({ ...late.config, saveOpenDraft: true, findObservedEod: reused });
  assert.deepEqual(late.requests, [SOURCE]);
  assert.equal(expired.status, "past_cutoff");
  assert.equal(expired.openDraftId, null);
  assert.equal(expired.nasdaqEod.status, "reference_only");
});

test("one local draft ID supports inspection, manual recording and duplicate protection", async (t) => {
  const config = options(t, ["2026-12-01T05:00:00.000Z", "2026-12-01T05:05:00.000Z"]);
  const report = await prepareSouthernDailyPacket({ ...config, saveOpenDraft: true });
  const asOf = "2026-12-01T05:20:00.000Z";
  const input = { directory: config.ledgerDir, protocol, id: report.openDraftId, asOf, clock: () => asOf };
  assert.match(report.openDraftId, /^[a-f0-9]{64}$/);
  assert.equal(readSourcePrefix({ directory: input.directory, protocol, asOf }).totalReceipts, 0);
  const shown = useSouthernOpenDraft(input);
  assert.equal(shown.status, "review_before_recording");
  assert.equal(shown.source, "fred");
  assert.deepEqual(shown.entry, report.statusCheck.candidateOpenEntry);
  assert.equal(shown.writesReceipt, false);
  const saved = useSouthernOpenDraft({ ...input, record: true });
  assert.equal(saved.kind, "open");
  assert.equal(saved.recordedAt, asOf);
  assert.equal(readSourcePrefix({ directory: input.directory, protocol, asOf }).archivedReceipts, 1);
  assert.equal(useSouthernOpenDraft(input).status, "availability_already_recorded");
  assert.throws(() => useSouthernOpenDraft({ ...input, record: true }), /availability_already_recorded/);
});

test("an EOD draft remains tied to exact evidence and cannot be recorded if review crosses cutoff", async (t) => {
  const { config } = fallback(t, ["2026-12-01T05:00:00.000Z", "2026-12-01T05:01:00.000Z", "2026-12-01T05:02:00.000Z"]);
  const report = await prepareSouthernDailyPacket({ ...config, saveOpenDraft: true });
  const asOf = "2026-12-01T06:59:59.000Z";
  const input = { directory: config.ledgerDir, protocol, id: report.openDraftId, asOf };
  assert.equal(useSouthernOpenDraft(input).source, "nasdaq_eod_pending_fred");
  assert.equal(useSouthernOpenDraft({ ...input, asOf: "2026-12-01T07:00:00.000Z" }).status, "expired");
  assert.throws(() => useSouthernOpenDraft({ ...input, record: true, clock: () => "2026-12-01T07:00:00.000Z" }), /pre-cutoff/);
  assert.throws(() => useSouthernOpenDraft({ ...input, id: "../malformed" }), /SHA-256/);
  writeFileSync(report.sourceFilesForReview.nasdaqEod.file, "{}");
  assert.throws(() => useSouthernOpenDraft({ ...input, record: true, clock: () => asOf }), /no longer matches its hash/);
  assert.equal(readSourcePrefix({ directory: input.directory, protocol, asOf }).totalReceipts, 0);
});
