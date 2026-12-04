import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capturePairedVolatility, summarizePairedVolatility } from "../lib/vxn-paired-evidence.mjs";
import { checkFiveDayCollection } from "../lib/top-up-five-day-collection.mjs";
import { captureCheckedFiveDayPair } from "../lib/top-up-five-day-checked-capture.mjs";
import availability from "../lib/qdii-prior-close.js";
import stores from "../lib/qdii-forward-sources.js";
import issuerStatus from "../lib/qdii-southern-preflight.js";
import navSource from "../lib/qdii-southern-nav-check.js";
import forward from "../lib/top-up-forward.js";
import archived from "../lib/top-up-forward-archive.js";
import lineage from "../lib/top-up-capture-lineage-audit.js";
import observe from "../lib/top-up-five-day-observe.js";
import incremental from "../lib/top-up-five-day-incremental.js";
import refresh from "../scripts/study-top-up-forward-refresh.js";

const require = createRequire(import.meta.url);
const baseFeed = require("../research-protocols/top-up-forward-v1.json");
const baseDip = require("../research-protocols/top-up-local-forward-v2.json");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const observerProtocol = require("../research-protocols/qdii-southern-five-day-checkpoint-observer-v1.json");
const extension = require("../research-protocols/nasdaq-calendar-extension-2027.json");
const calendar = availability.defaultPriorCloseCalendar;
const begin = "2024-01-02", last = "2027-02-12", settledAt = "2027-02-13T05:00:00.000Z";
const archiveCheckedAt = "2027-02-13T04:00:00.000Z";
const width = (n, intercept) => ({ center: Array(n).fill(0), scale: Array(n).fill(1), intercepts: [0, intercept],
  coefficients: Array.from({ length: 2 }, () => Array(n).fill(0)) });
const lock = { start: protocol.start, fundingYear: 2026, sha256: "a".repeat(64),
  models: [4000, 80000].map((budgetCents) => ({ budgetCents, initial: { fitted: { withRelative: width(6, 1) } },
    checkpoints: [1, 2, 3, 4].map((offset) => ({ offset, fitted: {
      price: width(4, offset === 1 ? 1 : -1), withRelative: width(6, -1) } })) })) };

function weekdays(from, to) {
  const result = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86_400_000) {
    const stamp = new Date(t);
    if ([1, 2, 3, 4, 5].includes(stamp.getUTCDay())) result.push(stamp.toISOString().slice(0, 10));
  }
  return result;
}

function rehearsal(t) {
  // Test data never uses the worktree's persistent evidence location or wall clock.
  const root = mkdtempSync(join(tmpdir(), "five-day-synthetic-rehearsal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const evidence = join(root, "fund"), directory = join(root, "market"), journalPath = join(root, "journal.json");
  const pairs = join(root, "pairs"), latePairs = join(root, "late-pairs"), lateRecheckPairs = join(root, "late-recheck-pairs");
  mkdirSync(evidence);
  const closedDates = [...new Set([...calendar.closedDates, ...[2024, 2025, 2026].flatMap((year) =>
    require(`../research-protocols/southern-i-announced-terms-${year}.json`).nasdaqCalendar.closedDates)])];
  const closed = new Set(closedDates);
  const marketRows = weekdays(begin, last).filter((d) => !closed.has(d))
    .map((date, i) => ({ date, adjustedClose: 110 + i / 8 }));
  const anchor = marketRows.filter(({ date }) => date <= baseFeed.anchor.through);
  const feed = { ...baseFeed, anchor: { ...baseFeed.anchor, sessions: anchor.length, marketSha256: forward.seriesHash(anchor) } };
  const localDip = { ...baseDip, feedProtocolSha256: forward.digest(JSON.stringify(feed)) };
  const openDays = weekdays(protocol.start, last).filter((d) => !closed.has(d));
  const funded = ["01", "14", "28"].map((d) => openDays.findIndex((open) => open >= "2026-12-" + d));
  const needPairs = new Set(funded.flatMap((i) => openDays.slice(i, i + 3)));
  const source = (name, bytes, role, url) => {
    const file = join(root, name);
    writeFileSync(file, bytes);
    return { file, role, url };
  };
  const series = (column, rows, value) =>
    Buffer.from(["observation_date," + column, ...rows.map((row, i) => row.date + "," + value(row, i))].join("\n") + "\n");
  const marketCsv = (rows) => series("NASDAQ100", rows, ({ adjustedClose }) => adjustedClose);
  const record = (entry, asOf, items) => stores.recordWithSources({ directory: evidence, protocol, asOf,
    entry: { ...entry, shareCode: protocol.shareCode }, manifest: { items } });
  const archiveClose = (rows, asOf) => refresh.archiveDownloadedForward({ directory, journalPath, data: marketCsv(rows),
    calendar: Buffer.from(JSON.stringify(extension)), stage: (csv, cal, previous) => {
      const data = readFileSync(csv), calendarBytes = readFileSync(cal);
      const prior = previous ? JSON.parse(previous) : undefined;
      const { report, journal } = forward.buildTopUpForward({ protocol: feed, market: forward.parseFredNdxCsv(data.toString()),
        capturedAt: asOf, journal: prior, calendarExtension: JSON.parse(calendarBytes) });
      return { journalBytes: Buffer.from(JSON.stringify(journal)), report: { through: report.through,
        validationSessions: report.validationSessions, inputSha256: { csv: forward.digest(data), calendar: forward.digest(calendarBytes) },
        v1: { protocolSha256: report.protocolSha256, appendedCapture: journal.captures.length > (prior?.captures.length ?? 0) },
        v2: { protocolSha256: forward.digest(JSON.stringify(localDip)), feedCaptureSha256: journal.captures.at(-1).hash } } };
    } });
  let lastArchived = "";
  let beforeFirstPair, firstPair;
  for (const date of weekdays(protocol.start, last)) {
    const capturedAt = date + "T04:30:00.000Z", receiptAt = date + "T05:00:00.000Z";
    if (closed.has(date)) {
      record({ kind: "closed", date }, receiptAt, [source("synthetic-closure.txt", "Synthetic closure", "dealing",
        "https://www.nffund.com/fixture/closed")]);
      continue;
    }
    const available = marketRows.filter((row) => row.date < date), prior = available.at(-1);
    if (prior.date !== lastArchived) {
      archiveClose(available, capturedAt);
      lastArchived = prior.date;
    }
    if (needPairs.has(date)) {
      const vxn = series("VXNCLS", available, (_, i) => 10 + (i % 16)), vix = series("VIXCLS", available, (_, i) => 8 + (i % 10));
      const vxnFile = source("synthetic-vxn.csv", vxn).file, vixFile = source("synthetic-vix.csv", vix).file;
      const input = { vxnFile, vixFile, protocol, calendar, cutoffLocal: "13:30", clock: () => capturedAt };
      if (date === protocol.start) {
        const journal = JSON.parse(readFileSync(journalPath));
        const replay = archived.readForwardArchive({ directory, journal, feed, localDip });
        const captureHistory = lineage.auditSavedCaptureInputs({ directory, journal, feed, localDip, verifiedArchive: replay });
        const verifiedMarket = { marketArchiveStatus: replay.status, marketThrough: replay.through, captureHistory,
          checkedMarket: forward.buildTopUpForward({ protocol: feed, market: replay.market, journal, capturedAt,
            calendarExtension: extension }).report, marketInput: { market: replay.market,
              calendar: { from: begin, through: calendar.calendarVerifiedThrough, closedDates } } };
        const inspectAt = (asOf, candidate) => checkFiveDayCollection({ asOf, observation: { start: protocol.start,
          status: "awaiting_verified_open", scoredSchedules: 0, scoringRegistration: { status: "verified_pre_start_scoring", files: 83 } },
          protocol, calendar, candidate, fundArchive: { receipts: [] }, market: verifiedMarket });
        const candidate = { cutoffLocal: "13:30", vxn, vix };
        beforeFirstPair = inspectAt(capturedAt, candidate);
        const result = captureCheckedFiveDayPair({ directory: pairs, candidate, protocol, calendar, inspectAt,
          clock: () => capturedAt, allowLocalRetention: true });
        assert.equal(result.status, "eligible_pair_archived");
        firstPair = result.capture;
      } else {
        capturePairedVolatility({ ...input, directory: pairs });
      }
      capturePairedVolatility(date === protocol.start ?
        { ...input, directory: latePairs, cutoffLocal: "15:00", clock: () => date + "T05:45:00.000Z" } :
        { ...input, directory: latePairs });
      capturePairedVolatility(date === openDays[funded[0] + 2] ?
        { ...input, directory: lateRecheckPairs, cutoffLocal: "15:00", clock: () => date + "T05:45:00.000Z" } :
        { ...input, directory: lateRecheckPairs });
    }
    const [y, m, d] = date.split("-").map(Number);
    const status = { code: "ETS-5BP00000", data: { currentDate: `${y}\u5e74${m}\u6708${d}\u65e5`,
      fundlist: [{ fundCode: protocol.shareCode, sgStatus: 1,
        remark: "\u81ea2026\u5e7411\u670823\u65e5\u8d77\uff0c\u672c\u57fa\u91d1I\u7c7b\u4efd\u989d\u7684\u5927\u989d\u7533\u8d2d\uff08\u542b\u5b9a\u6295\u548c\u8f6c\u6362\u8f6c\u5165\uff09\u9650\u989d\u8c03\u6574\u4e3a1000\u5143\u3002" }] } };
    record({ kind: "open", date, cutoffLocal: "13:30", limitCents: 100000, minOrderCents: 100,
      priorCloseDate: prior.date, priorClose: prior.adjustedClose }, receiptAt, [
      source("synthetic-status.json", JSON.stringify(status), "dealing", issuerStatus.SOURCE),
      source("synthetic-close.csv", marketCsv(available), "ndx", availability.FRED_SOURCE)
    ]);
  }
  const journal = JSON.parse(readFileSync(journalPath));
  const market = archived.readForwardArchive({ directory, journal, feed, localDip });
  assert.equal(market.status, "verified_offline_replay");
  const captureHistory = lineage.auditSavedCaptureInputs({ directory, journal, feed, localDip, verifiedArchive: market });
  const checked = forward.buildTopUpForward({ protocol: feed, market: market.market, journal, capturedAt: archiveCheckedAt,
    calendarExtension: extension }).report;
  const state = (asOf, pairDir = pairs, captures = captureHistory) => {
    const fundArchive = stores.readSourcePrefix({ directory: evidence, protocol, asOf });
    const ranks = summarizePairedVolatility({ directory: pairDir, protocol, calendar, asOf, fundArchive, captureHistory: captures,
      includeConservative: true, marketInput: { market: market.market, calendar: { from: begin, through: calendar.calendarVerifiedThrough, closedDates } } });
    return observe.buildCheckpointObservation({ lock, protocol, asOf, fundArchive, market: market.market, checked,
      captureHistory: captures, conservativeDetails: ranks.conservativeDetails });
  };
  const finishNav = () => {
    const stamp = (d) => d.replaceAll("-", "");
    const rows = [[navSource.ANCHOR.date, navSource.ANCHOR.unitNav], ...openDays.map((date, i) => [date, 2 + (i % 7) / 100])];
    const nav = rows.map(([, value]) => value);
    const item = source("synthetic-nav.json", JSON.stringify({ code: "ETS-5BP00000", data: {
      startDate: stamp(rows[0][0]), endDate: stamp(last), dtlist: rows.map(([date]) => stamp(date)), navList: nav, navLJList: nav
    } }), "nav", navSource.SOURCE);
    for (const [date, reinvestedNav] of rows.slice(1)) record({ kind: "nav", date, reinvestedNav }, settledAt, [item]);
  };
  return { beforeFirstPair, state, finishNav, latePairs, lateRecheckPairs, captureHistory,
    corruptFirstPair: () => writeFileSync(join(pairs, "inputs", firstPair.vixSha256 + ".vix.csv"), "damaged fixture") };
}

test("synthetic archived inputs reach settlement only with timely shared evidence throughout", (t) => {
  const run = rehearsal(t);
  assert.equal(run.beforeFirstPair.status, "eligible_pair_preview_not_archived");
  assert.equal(run.captureHistory.every(({ status }) => status === "verified_saved_inputs"), true);
  const pending = run.state(archiveCheckedAt);
  const attribute = (state) => incremental.buildFiveDayIncremental({ ...state,
    scoringRegistration: { status: "verified_pre_start_scoring", files: 83 } }, observerProtocol);
  assert.equal(pending.modeledFundedSchedules, 6);
  assert.equal(pending.scoredSchedules, 0);
  assert.equal(pending.firstOpeningGap, null);
  assert.equal(pending.outcomes.every(({ status }) => status === "awaiting_source_verified_nav"), true);
  run.finishNav();

  const scored = run.state(settledAt);
  assert.equal(scored.status, "all_schedules_matched");
  assert.equal(scored.scoredSchedules, 6);
  assert.equal(scored.authorizesChange, false);
  assert.equal(new Set(scored.outcomes.map(({ mark }) => mark)).size, 1);
  assert.ok(scored.outcomes.every(({ edges, decisions }) =>
    Number.isFinite(edges.withRelative) && edges.earliest === 0 && decisions.withRelative.lag === 1 && decisions.price.lag === 2));
  const attributed = attribute(scored);
  assert.equal(attributed.distinctMatchedFundingDatesAcrossAmounts, 3);
  assert.ok(attributed.amounts.every(({ distinctDatesWithDifferentRelease, worstLeaveOneFundingDateOutVsPricePercent }) =>
    distinctDatesWithDifferentRelease === 3 && Number.isFinite(worstLeaveOneFundingDateOutVsPricePercent)));
  assert.equal(attribute(pending).scoredSchedules, 0);
  assert.equal(attribute(pending).coverage.waitingForOfficialNav, 6);

  const late = run.state(settledAt, run.latePairs);
  assert.equal(late.scoredSchedules, 4);
  assert.ok(late.outcomes.filter(({ payday }) => payday === 1).every(({ status, edges }) =>
    status === "missing_conservative_cutoff_pair" && edges === undefined));
  const lateEntryReport = attribute(late);
  assert.ok(lateEntryReport.amounts.every(({ allPaydaysMatched, equalDateMeanVsPricePercent }) =>
    !allPaydaysMatched && equalDateMeanVsPricePercent === null));
  assert.deepEqual(lateEntryReport.coverage.entryPairGapDates, [protocol.start]);
  const lateRecheck = attribute(run.state(settledAt, run.lateRecheckPairs));
  assert.equal(lateRecheck.scoredSchedules, 4);
  assert.deepEqual(lateRecheck.coverage.entryPairGapDates, []);
  assert.deepEqual(lateRecheck.coverage.recheckPairGapDates, ["2026-12-03"]);
  assert.ok(lateRecheck.amounts.every(({ rows }) => rows[0].pairGaps.length === 1 &&
    rows[0].pairGaps[0].policy === "price" && rows[0].pairGaps[0].checkpoint === 2 &&
    rows[0].volatilityVsPricePercent === undefined));
  const laterOnly = run.captureHistory.filter(({ through }) => through !== "2026-11-30");
  assert.ok(laterOnly.some(({ through, capturedAt, status }) => through > "2026-11-30" &&
    capturedAt > protocol.start + "T05:00:00.000Z" && status === "verified_saved_inputs"));
  const withoutOriginal = run.state(settledAt, undefined, laterOnly);
  assert.equal(withoutOriginal.scoredSchedules, 0);
  assert.deepEqual(withoutOriginal.firstOpeningGap, { date: protocol.start, reason: "prior_official_close_not_verified_before_receipt" });
  assert.deepEqual(attribute(withoutOriginal).coverage.openingEvidenceGap, withoutOriginal.firstOpeningGap);
  run.corruptFirstPair();
  assert.throws(() => run.state(settledAt), /matches its hash/);
});
