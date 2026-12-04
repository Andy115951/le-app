const test = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { buildTopUpForward, parseFredNdxCsv, digest, seriesHash } = require("../lib/top-up-forward");
const { buildForwardReadiness } = require("../lib/top-up-forward-readiness");
const { readForwardArchive } = require("../lib/top-up-forward-archive");
const { auditSavedCaptureInputs, auditCaptureLineage } = require("../lib/top-up-capture-lineage-audit");
const { auditFundWindow } = require("../lib/top-up-nomination-source-audit");
const { recordCathayOpenWithCheckedClose, verifyCathayWriteArchive } = require("../lib/qdii-cathay-close-audit");
const { recordWithSources, readSourcePrefix } = require("../lib/qdii-forward-sources");
const { FRED_SOURCE } = require("../lib/qdii-prior-close");
const { SOURCE: STATUS_SOURCE } = require("../lib/qdii-southern-preflight");
const { ANCHOR, SOURCE: NAV_SOURCE } = require("../lib/qdii-southern-nav-check");
const { archiveDownloadedForward } = require("../scripts/study-top-up-forward-refresh");

const baseFeed = require("../research-protocols/top-up-forward-v1.json");
const baseDip = require("../research-protocols/top-up-local-forward-v2.json");
const extension = require("../research-protocols/nasdaq-calendar-extension-2027.json");
const cathay = require("../research-protocols/qdii-forward-shadow-v1.json");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const postDrop = require("../research-protocols/qdii-southern-post-drop-forward-v1.json");
const normalized = require("../research-protocols/qdii-southern-normalized-forward-v1.json");
const pullback = require("../research-protocols/qdii-southern-pullback-forward-v1.json");
const csvOf = (rows) => Buffer.from("observation_date,NASDAQ100\n" + rows.map(({ date, adjustedClose }) =>
  `${date},${adjustedClose}\n`).join(""));

test("Two real archive paths distinguish earlier and later fund witnesses on the first day, through valuation", (t) => {
  const root = mkdtempSync(join(tmpdir(), "stock-synthetic-two-fund-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, "market"), journalPath = join(root, "journal.json");
  const date = "2026-12-01", priorCloseDate = "2026-11-30", priorClose = 95.5;
  const anchor = Array.from({ length: 430 }, (_, i) => new Date(Date.parse(baseFeed.anchor.through) - (429 - i) * 86400000))
    .filter((d) => ![0, 6].includes(d.getUTCDay())).map((d) => ({ date: d.toISOString().slice(0, 10), adjustedClose: 100 }));
  const beforePrior = [...anchor, { date: "2026-11-27", adjustedClose: 97 }];
  const afterPrior = [...beforePrior, { date: priorCloseDate, adjustedClose: priorClose }];
  const nextMarket = [...afterPrior, { date, adjustedClose: 96.5 }];
  const feed = { ...baseFeed, anchor: { ...baseFeed.anchor, sessions: anchor.length, marketSha256: seriesHash(anchor) } };
  const localDip = { ...baseDip, feedProtocolSha256: digest(JSON.stringify(feed)) };
  const save = (rows, capturedAt) => archiveDownloadedForward({ directory, journalPath, data: csvOf(rows),
    calendar: Buffer.from(JSON.stringify(extension)), stage: (csv, cal, prior) => {
      const raw = readFileSync(csv), calendar = readFileSync(cal), previous = prior ? JSON.parse(prior) : undefined;
      const { report, journal } = buildTopUpForward({ protocol: feed, market: parseFredNdxCsv(raw.toString()),
        journal: previous, capturedAt, calendarExtension: JSON.parse(calendar) });
      return { journalBytes: Buffer.from(JSON.stringify(journal)), report: { through: report.through,
        validationSessions: report.validationSessions, inputSha256: { csv: digest(raw), calendar: digest(calendar) },
        v1: { protocolSha256: report.protocolSha256, appendedCapture: journal.captures.length > (previous?.captures.length ?? 0) },
        v2: { protocolSha256: digest(JSON.stringify(localDip)), feedCaptureSha256: journal.captures.at(-1).hash } } };
    } });
  const source = (name, bytes, role, url) => {
    const file = join(root, name);
    writeFileSync(file, bytes);
    return { file, role, url };
  };
  const record = (protocol, entry, asOf, items) => recordWithSources({ directory: join(root, protocol.id),
    protocol, asOf, entry: { date, shareCode: protocol.shareCode, ...entry }, manifest: { items } });
  const read = (asOf) => {
    const journal = JSON.parse(readFileSync(journalPath, "utf8"));
    const archive = readForwardArchive({ directory, journal, feed, localDip });
    const captureHistory = auditSavedCaptureInputs({ directory, journal, feed, localDip, verifiedArchive: archive });
    const qdiiArchives = [cathay, southern].map((protocol) => ({ protocol,
      archive: readSourcePrefix({ directory: join(root, protocol.id), protocol, asOf }) }));
    const report = buildForwardReadiness({ feed, localDip, journal, ...archive, asOf, captureHistory, qdiiArchives,
      screen: { postDrop, normalized, pullback, archiveVerified: archive.status === "verified_offline_replay" } });
    return { ...report, archive, captureHistory, qdiiArchives };
  };

  save(beforePrior, "2026-11-28T07:00:00.000Z");
  const base = { kind: "open", cutoffLocal: "14:00", minOrderCents: 100, priorCloseDate, priorClose };
  const ndx = source("synthetic-ndx.csv", csvOf(afterPrior), "ndx", FRED_SOURCE);
  const cathayDealing = source("synthetic-cathay-status.txt", "Fictional issuer publication", "dealing", "https://www.gtfund.com/fixture/dealing");
  const guardDir = join(root, "guarded-cathay");
  const guardEntry = { ...base, date, shareCode: cathay.shareCode, netCapacityCents: 60000 };
  const guarded = (recordedAt) => recordCathayOpenWithCheckedClose({ directory: guardDir, protocol: cathay, entry: guardEntry,
    manifest: { items: [ndx, cathayDealing] }, clock: () => recordedAt, verifyPriorCapture: (checkedAt) =>
      verifyCathayWriteArchive({ entry: guardEntry, protocol: cathay, recordedAt: checkedAt, directory, localDip, feed,
        journal: JSON.parse(readFileSync(journalPath, "utf8")) }) });
  assert.throws(() => guarded("2026-12-01T04:14:00.000Z"), /earlier confirmed Nasdaq close missing/);
  assert.equal(existsSync(guardDir), false);
  record(cathay, { ...base, netCapacityCents: 60000 }, "2026-12-01T04:15:00.000Z", [ndx,
    cathayDealing]);
  const early = read("2026-12-01T04:20:00.000Z");
  assert.equal(early.qdii[0].collectionChain.status, "recorded_opening_has_fred_link_gap");
  assert.equal(early.qdii[1].collectionChain.status, "archive_prior_close_before_opening_receipt");

  save(afterPrior, "2026-12-01T04:30:00.000Z");
  const accepted = guarded("2026-12-01T04:32:00.000Z");
  assert.equal(accepted.priorCapture.capturedAt, "2026-12-01T04:30:00.000Z");
  assert.equal(readSourcePrefix({ directory: guardDir, protocol: cathay, asOf: accepted.recordedAt }).receipts.length, 1);
  const status = { code: "ETS-5BP00000", data: { currentDate: "2026\u5e7412\u67081\u65e5", fundlist: [{
    fundCode: southern.shareCode, sgStatus: 1,
    remark: "\u81ea2026\u5e7412\u67081\u65e5\u8d77\uff0c\u672c\u57fa\u91d1I\u7c7b\u4efd\u989d\u7684\u5927\u989d\u7533\u8d2d" +
      "\uff08\u542b\u5b9a\u6295\u548c\u8f6c\u6362\u8f6c\u5165\uff09\u9650\u989d\u8c03\u6574\u4e3a1000\u5143\u3002" }] } };
  record(southern, { ...base, limitCents: 100000 }, "2026-12-01T05:00:00.000Z", [ndx,
    source("synthetic-southern-status.json", JSON.stringify(status), "dealing", STATUS_SOURCE)]);
  const sameDay = read("2026-12-01T05:01:00.000Z");
  assert.deepEqual(sameDay.qdii.map(({ collectionChain }) => collectionChain.openFredLinkStatus),
    ["no_pre_receipt_capture", "linked_to_saved_inputs"]);
  save(nextMarket, "2026-12-02T01:00:00.000Z");
  const waiting = read("2026-12-02T01:15:00.000Z");
  assert.deepEqual(waiting.qdii.map(({ pendingPublishedNav }) => pendingPublishedNav), [[date], [date]]);
  const coverage = waiting.observedFundSourceCoverage;
  assert.equal(coverage.status, "checked_completed_days");
  assert.deepEqual(coverage.funds.map(({ shareCode, requirements, status, firstSourceGap, firstMissingPublishedNav }) =>
    [shareCode, requirements, status, firstSourceGap?.reason, firstMissingPublishedNav?.date]), [
    ["160213", "ordinary", "source_gap", "no_pre_receipt_capture", date],
    ["021000", "ordinary", "valuation_pending", undefined, date],
    ["021000", "pre_receipt_fred_only", "valuation_pending", undefined, date]
  ]);

  const navAt = "2026-12-02T03:00:00.000Z", nav = 1.75;
  record(cathay, { kind: "nav", reinvestedNav: nav }, navAt, [source("synthetic-cathay-nav.txt", "Fictional NAV", "nav",
    "https://www.gtfund.com/fixture/nav")]);
  const navDate = ANCHOR.date.replaceAll("-", ""), nowDate = date.replaceAll("-", "");
  record(southern, { kind: "nav", reinvestedNav: nav }, navAt, [source("synthetic-southern-nav.json",
    JSON.stringify({ code: "ETS-5BP00000", data: { startDate: navDate, endDate: nowDate, dtlist: [navDate, nowDate],
      navList: [ANCHOR.unitNav, nav], navLJList: [ANCHOR.cumulativeNav, nav] } }), "nav", NAV_SOURCE)]);
  const audits = (input) => {
    const { archive, captureHistory, qdiiArchives } = input;
    const { cohorts } = auditCaptureLineage({ market: archive.market, captureHistory, qdiiArchives });
    return qdiiArchives.map(({ archive: fund }, i) => auditFundWindow({ archive: fund, start: date, mark: date,
      requireFred: true, links: cohorts[i].opens }));
  };
  const priced = read(navAt);
  assert.deepEqual(priced.qdii.map(({ validationDealingDays, pendingPublishedNav }) => [validationDealingDays, pendingPublishedNav]),
    [[1, []], [1, []]]);
  assert.deepEqual(audits(priced).map(({ status }) => status), ["source_gap", "sample_sources_verified_not_independent_confirmation"]);
  assert.equal(priced.nominationSourceAudit.state, "no_nominations_to_audit");
  assert.equal(priced.evidenceGate.state, "keep_benchmark");

  const historicalPath = join(directory, "inputs", digest(csvOf(afterPrior)) + ".csv");
  writeFileSync(historicalPath, "Corrupted synthetic historic input\n");
  const damaged = read(navAt);
  assert.equal(damaged.archive.status, "verified_offline_replay");
  assert.deepEqual(audits(damaged).map(({ firstGap }) => firstGap?.reason),
    ["no_pre_receipt_capture", "historical_capture_inputs_unverified"]);
  assert.deepEqual(damaged.evidenceGate, priced.evidenceGate);
});
