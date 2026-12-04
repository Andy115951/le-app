import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkFiveDayCollection, previewFiveDaySourceFiles } from "../lib/top-up-five-day-collection.mjs";
import { captureCheckedFiveDayPair } from "../lib/top-up-five-day-checked-capture.mjs";
import { probeFiveDayFredPair } from "../lib/top-up-five-day-fred-pair.mjs";
import { capturePairedVolatility, inspectPairedVolatility, summarizePairedVolatility } from "../lib/vxn-paired-evidence.mjs";

const previous = "2026-11-30", expectedBuffer = "2026-11-27", date = "2026-12-01";
const verified = "verified_pre_start_scoring";
const asOf = "2026-11-30T22:00:00.000Z";
const rows = [];
for (let t = Date.parse("2024-01-01"); t <= Date.parse(previous); t += 86_400_000) {
  const utc = new Date(t);
  if ([1, 2, 3, 4, 5].includes(utc.getUTCDay())) rows.push({ date: utc.toISOString().slice(0, 10), adjustedClose: 20000 + rows.length });
}
const calendar = { calendarVerifiedThrough: "2027-01-01", closedDates: [] };
const observation = { start: date, status: "awaiting_verified_open", scoredSchedules: 0, scoringRegistration: { status: verified, files: 83 } };
const market = { marketArchiveStatus: "verified_offline_replay", marketThrough: previous,
  marketInput: { market: rows, calendar: { from: rows[0].date, through: calendar.calendarVerifiedThrough, closedDates: [] } },
  checkedMarket: { calendarVerifiedThrough: calendar.calendarVerifiedThrough, waitingForConfirmedCloses: [] },
  captureHistory: [{ status: "verified_saved_inputs", through: previous, capturedAt: asOf }] };
const protocol = { shareCode: "021000", start: date };
const base = { asOf, observation, protocol, calendar, market, fundArchive: { receipts: [] } };
const csv = (key, list) => Buffer.from("observation_date," + key + "\n" + list.map((row) => row.date + ",20").join("\n") + "\n");
const candidate = (list, cutoffLocal = "14:00") => ({ cutoffLocal, vxn: csv("VXNCLS", list), vix: csv("VIXCLS", list) });

test("a verified prior close, buffer, and full common history give a preview but not evidence", () => {
  const result = checkFiveDayCollection({ ...base, candidate: candidate(rows) });
  assert.equal(result.status, "eligible_pair_preview_not_archived");
  assert.equal(result.pair.observedOn, expectedBuffer);
  assert.equal(result.pair.pairedLookbackObservations, 504);
  assert.equal(result.authorizesChange, false);
  assert.equal(result.scoredSchedules, 0);
  assert.equal(checkFiveDayCollection(base).status, "verified_ndx_preview_pair_next");
});

test("both series can have the correct latest date and still fail the conservative history check", () => {
  const thin = checkFiveDayCollection({ ...base, candidate: { ...candidate(rows), vix: csv("VIXCLS", rows.slice(-30)) } });
  assert.equal(thin.status, "ineligible_conservative_pair");
  assert.equal(thin.pair.status, "insufficient_vxn_history_in_captured_file");
  assert.equal(thin.pair.pairedLookbackObservations, 28);
  const stale = checkFiveDayCollection({ ...base, candidate: candidate(rows.slice(0, -2)) });
  assert.equal(stale.pair.status, "snapshot_not_latest_or_one_session_back");
});

test("the archived cutoff and pre-receipt NDX provenance take priority over a valid pair", () => {
  const archivedOpen = { recordedAt: "2026-11-30T21:59:00.000Z", entry: { kind: "open", date,
    cutoffLocal: "13:00", priorCloseDate: previous, priorClose: rows.at(-1).adjustedClose } };
  const input = { ...base, fundArchive: { receipts: [archivedOpen] } };
  assert.equal(checkFiveDayCollection({ ...input, candidate: candidate(rows) }).status, "declared_cutoff_conflicts_with_archived_receipt");
  assert.equal(checkFiveDayCollection({ ...input, candidate: candidate(rows, "13:00") }).status,
    "archived_open_without_verified_pre_receipt_ndx");
  const onTime = { ...input, asOf: "2026-12-01T05:00:00.000Z" };
  assert.equal(checkFiveDayCollection({ ...onTime, candidate: candidate(rows, "13:00") }).status, "cutoff_passed");
});

test("an opening-prefix gap, unverified runtime or pre-start date cannot be turned into a new observation", () => {
  const earlier = { ...observation, firstOpeningGap: { date, reason: "missing_pre_cutoff_evidence" } };
  assert.equal(checkFiveDayCollection({ ...base, observation: earlier }).status, "earlier_opening_gap_not_repaired_here");
  assert.throws(() => checkFiveDayCollection({ ...base, observation: { ...observation, scoringRegistration: null } }), /verified frozen/);
  const before = checkFiveDayCollection({ ...base, asOf: "2026-11-30T08:00:00.000Z" });
  assert.equal(before.status, "awaiting_start");
  assert.equal(before.expectedNdxCloseDate, previous);
});

test("do not borrow an earlier NDX record or test the pair before the modeled volatility session ends", () => {
  const withoutCapture = { ...market, captureHistory: [{ status: "verified_saved_inputs", through: expectedBuffer, capturedAt: asOf }] };
  assert.equal(checkFiveDayCollection({ ...base, market: withoutCapture, candidate: candidate(rows) }).status,
    "awaiting_verified_ndx_archive");
  const beforeVolClose = "2026-11-30T21:06:00.000Z";
  const current = { ...market, captureHistory: [{ ...market.captureHistory[0], capturedAt: beforeVolClose }] };
  assert.equal(checkFiveDayCollection({ ...base, asOf: beforeVolClose, market: current, candidate: candidate(rows) }).status,
    "pair_capture_clock_or_calendar_not_eligible");
});

function captureFixture(t) {
  const root = mkdtempSync(join(tmpdir(), "five-day-guarded-capture-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, "pair-archive");
  return { root, directory, candidate: candidate(rows), protocol, calendar,
    inspectAt: (time, inputs) => checkFiveDayCollection({ ...base, asOf: time, candidate: inputs, pairDirectory: directory }),
    clock: () => asOf, allowLocalRetention: true };
}

test("guarded capture archives the exact reviewed bytes even if the original inputs change", (t) => {
  const inputs = captureFixture(t), vixBefore = Buffer.from(inputs.candidate.vix);
  const { inspectAt } = inputs;
  const report = captureCheckedFiveDayPair({ ...inputs, inspectAt: (time, stable) => {
    inputs.candidate.vix.fill(0);
    return inspectAt(time, stable);
  } });
  assert.equal(report.status, "eligible_pair_archived");
  assert.equal(report.pairArchived, true);
  assert.equal(report.authorizesChange, false);
  const { id, vixSha256 } = report.capture;
  assert.deepEqual(readFileSync(join(inputs.directory, "inputs", vixSha256 + ".vix.csv")), vixBefore);
  assert.equal(inspectPairedVolatility({ ...inputs, id, asOf }).capturedAt, asOf);
});

test("guarded capture cannot write before the trial, without retention, or with incomplete common history", (t) => {
  const inputs = captureFixture(t);
  assert.throws(() => captureCheckedFiveDayPair({ ...inputs, allowLocalRetention: false }), /permission/);
  const before = captureCheckedFiveDayPair({ ...inputs, clock: () => "2026-11-30T08:00:00.000Z" });
  assert.equal(before.status, "awaiting_start");
  const short = captureCheckedFiveDayPair({ ...inputs, candidate: { ...inputs.candidate, vix: csv("VIXCLS", rows.slice(-30)) } });
  assert.equal(short.status, "ineligible_conservative_pair");
  assert.equal(short.pairArchived, false);
  assert.equal(existsSync(inputs.directory), false);
});

test("even when preview passes, finishing verification exactly at the cutoff archives nothing", (t) => {
  const inputs = captureFixture(t);
  const times = [asOf, asOf, asOf, "2026-12-01T05:59:59.999Z", "2026-12-01T06:00:00.000Z"];
  const report = captureCheckedFiveDayPair({ ...inputs, clock: () => times.shift() });
  assert.equal(report.status, "cutoff_passed");
  assert.equal(report.pairArchived, false);
  assert.equal(existsSync(inputs.directory), false);
});

test("a newly archived conflicting cutoff stops a pending write without touching the archive", (t) => {
  const inputs = captureFixture(t);
  let calls = 0;
  const report = captureCheckedFiveDayPair({ ...inputs, inspectAt: (time, stable) => {
    const receipts = ++calls <= 1 ? [] : [{ recordedAt: asOf, entry: { kind: "open", date, cutoffLocal: "13:00" } }];
    return checkFiveDayCollection({ ...base, asOf: time, candidate: stable, fundArchive: { receipts } });
  } });
  assert.equal(report.status, "declared_cutoff_conflicts_with_archived_receipt");
  assert.equal(report.pairArchived, false);
  assert.equal(existsSync(inputs.directory), false);
});

function rawPair(inputs, vixDates, time) {
  const vxnFile = join(inputs.root, "raw-vxn.csv"), vixFile = join(inputs.root, "raw-vix.csv");
  writeFileSync(vxnFile, csv("VXNCLS", rows));
  writeFileSync(vixFile, csv("VIXCLS", vixDates));
  return capturePairedVolatility({ ...inputs, vxnFile, vixFile, cutoffLocal: "14:00", clock: () => time });
}

const pairFiles = (directory) => readdirSync(directory).filter((file) => file.endsWith(".paired-volatility.json"));

test("the guarded command reuses an eligible selected pair without recording another timestamp", (t) => {
  const inputs = captureFixture(t);
  const earlier = rawPair(inputs, rows, "2026-11-30T21:50:00.000Z");
  const result = captureCheckedFiveDayPair(inputs);
  assert.equal(result.status, "eligible_pair_already_archived");
  assert.equal(result.existingPair.capture.id, earlier.id);
  assert.equal(result.existingPair.pairedLookbackObservations, 504);
  assert.equal(result.pairArchived, false);
  assert.equal(pairFiles(inputs.directory).length, 1);
});

test("a short earlier buffered pair blocks a later full file, matching the frozen conservative selector", (t) => {
  const inputs = captureFixture(t);
  rawPair(inputs, rows.slice(0, -2), "2026-11-30T21:40:00.000Z"); // Too stale to become the shadowing pair.
  const short = rawPair(inputs, rows.slice(-30), "2026-11-30T21:50:00.000Z");
  rawPair(inputs, rows, "2026-11-30T21:55:00.000Z");
  const result = captureCheckedFiveDayPair(inputs);
  assert.equal(result.status, "earlier_pair_blocks_eligible_replacement");
  assert.equal(result.pairArchived, false);
  assert.equal(result.existingPair.capture.id, short.id);
  assert.equal(result.existingPair.rankStatus, "insufficient_vxn_history_in_captured_file");
  assert.equal(pairFiles(inputs.directory).length, 3);
  const receipt = { entry: { kind: "open", date, cutoffLocal: "14:00", priorCloseDate: previous,
    priorClose: rows.at(-1).adjustedClose }, recordedAt: asOf };
  const frozen = summarizePairedVolatility({ ...inputs, asOf, fundArchive: { receipts: [receipt] },
    marketInput: market.marketInput, captureHistory: market.captureHistory, includeConservative: true }).conservativeDetails[0];
  assert.equal(frozen.captureId, result.existingPair.capture.id);
  assert.equal(frozen.status, result.existingPair.rankStatus);
});

test("historical source readiness works before launch without implying the required next NDX is already captured", () => {
  const throughBuffer = rows.slice(0, -1);
  const preStart = { ...base, asOf: "2026-11-30T08:00:00.000Z",
    market: { ...market, marketThrough: expectedBuffer, marketInput: { ...market.marketInput, market: throughBuffer } },
    candidate: candidate(throughBuffer) };
  const result = previewFiveDaySourceFiles(preStart);
  assert.equal(result.status, "buffered_history_ready_preflight_only");
  assert.equal(result.expectedNdxCloseDate, previous);
  assert.equal(result.expectedBufferedDay, expectedBuffer);
  assert.equal(result.verifiedMarketThrough, expectedBuffer);
  assert.equal(result.pairedLookbackObservations, 504);
  assert.equal(result.authorizesChange, false);
  assert.equal(checkFiveDayCollection(preStart).status, "awaiting_start");
});

test("prelaunch readiness distinguishes a missing common target, thin history, and unverified NDX history", () => {
  const input = { ...base, asOf: "2026-11-30T08:00:00.000Z" };
  const missing = previewFiveDaySourceFiles({ ...input, candidate: { ...candidate(rows), vix: csv("VIXCLS", rows.slice(0, -2)) } });
  assert.equal(missing.status, "required_buffered_session_missing");
  const thin = previewFiveDaySourceFiles({ ...input, candidate: candidate(rows.slice(-30)) });
  assert.equal(thin.status, "buffered_history_not_verified");
  assert.equal(thin.pairedLookbackObservations, 28);
  const unchecked = previewFiveDaySourceFiles({ ...input, market: { marketArchiveStatus: "latest_capture_has_no_archive" },
    candidate: candidate(rows) });
  assert.equal(unchecked.status, "awaiting_verified_ndx_history");
});

test("explicit FRED probe requests only the two originals through the buffered day and summarizes them without bytes", async () => {
  const readiness = { ...base, asOf: "2026-11-30T08:00:00.000Z" };
  const window = checkFiveDayCollection(readiness);
  const seen = [];
  const result = await probeFiveDayFredPair({ readiness, window, fetcher: async (url, options) => {
    assert.equal(url.origin, "https://fred.stlouisfed.org");
    assert.equal(url.pathname, "/graph/fredgraph.csv");
    assert.equal(url.searchParams.get("coed"), expectedBuffer);
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    const key = url.searchParams.get("id");
    seen.push(key);
    return new Response(csv(key, rows.filter((row) => row.date >= url.searchParams.get("cosd") && row.date <= expectedBuffer)));
  } });
  assert.deepEqual(seen.sort(), ["VIXCLS", "VXNCLS"]);
  assert.equal(result.status, "buffered_history_ready_preflight_only");
  assert.deepEqual(result.captureContext, {
    windowStatus: "awaiting_start",
    archivedChannelCutoffLocal: null,
    channelCutoffStatus: "not_verified_in_fund_archive",
    retentionRightsStatus: "not_checked_by_probe",
    recordsCutoffEvidence: false
  });
  assert.equal(result.pairedLookbackObservations, 504);
  assert.deepEqual(result.feeds, { VXNCLS: { status: "csv_checked", latestDay: expectedBuffer },
    VIXCLS: { status: "csv_checked", latestDay: expectedBuffer } });
  assert.equal(result.authorizesChange, false);
});

test("A passed collection window stays passed even if the FRED sources are ready", async () => {
  const readiness = { ...base, asOf: "2026-12-01T07:00:00.000Z" };
  const window = checkFiveDayCollection(readiness);
  const result = await probeFiveDayFredPair({ readiness, window, fetcher: async (url) => new Response(
    csv(url.searchParams.get("id"), rows.filter((row) => row.date >= url.searchParams.get("cosd") && row.date <= expectedBuffer))) });
  assert.equal(result.status, "buffered_history_ready_preflight_only");
  assert.equal(result.captureContext.windowStatus, "cutoff_passed");
  assert.equal(result.captureContext.recordsCutoffEvidence, false);
});

test("a transport outage, HTML, too much data, or a later close does not become missing-market evidence", async () => {
  const readiness = { ...base, asOf: "2026-11-30T08:00:00.000Z" };
  const window = checkFiveDayCollection(readiness);
  const options = { readiness, window };
  const run = (answer) => probeFiveDayFredPair({ ...options,
    fetcher: async (url) => answer(url.searchParams.get("id")) });
  const mixed = await run((key) => {
    if (key === "VXNCLS") throw new Error("offline fixture");
    return new Response("<html>not data</html>");
  });
  assert.equal(mixed.status, "fred_inputs_unavailable");
  assert.equal(mixed.feeds.VXNCLS.status, "transport_unavailable");
  assert.equal(mixed.feeds.VIXCLS.status, "unexpected_series_header");
  const invalid = await run((key) => key === "VXNCLS" ? new Response("x".repeat(512 * 1024 + 1)) :
    new Response(csv("VIXCLS", rows.slice(-10))));
  assert.equal(invalid.feeds.VXNCLS.status, "response_too_large");
  assert.equal(invalid.feeds.VIXCLS.status, "out_of_range_session");
});
