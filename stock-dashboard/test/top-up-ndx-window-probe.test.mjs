import assert from "node:assert/strict";
import test from "node:test";
import { bindCandidateNdxProbe, probeCandidateNdx } from "../lib/top-up-ndx-window-probe.mjs";
import refresh from "../scripts/study-top-up-forward-refresh.js";

const candidate = {
  date: "2030-12-03", expectedUsCloseDate: "2030-12-02",
  scheduledUsCloseShanghai: "2030-12-03T05:00:00+08:00", protocolLatestCutoffShanghai: "2030-12-03T15:00:00+08:00"
};
const time = (local) => Date.parse(candidate.date + "T" + local + "+08:00");
const current = { alignment: "reports_current", nextCandidate: candidate,
  candidateClose: { expectedDate: candidate.expectedUsCloseDate, status: "awaiting_verified_archive",
    archivedThrough: "2030-11-29", earlierGap: null } };
const csv = (date) => Buffer.from(`observation_date,NASDAQ100\n${date},123\n`);
const run = (fetchCsv, window = current, clock = () => time("10:00:00")) => probeCandidateNdx(window, { clock, fetchCsv });

test("A bounded public read distinguishes present, missing, unreachable and invalid data without creating evidence", async () => {
  const present = await run(async (required) => {
    assert.equal(required, candidate.expectedUsCloseDate);
    return csv(required);
  });
  assert.deepEqual(present, { status: "source_contains_required_close", candidateDate: candidate.date,
    requiredCloseDate: candidate.expectedUsCloseDate, latestSourceDate: candidate.expectedUsCloseDate, writesEvidence: false,
    countsAsCutoffEvidence: false, confirmsFundAvailability: false });
  assert.equal((await run(() => csv("2030-11-29"))).status, "source_missing_required_close");
  assert.equal((await run(() => { throw new refresh.FredUnavailableError("test"); })).status, "source_unreachable");
  assert.equal((await run(() => csv(candidate.date))).status, "unverified_source_response");
  assert.equal((await run(() => Buffer.from("not a CSV"))).status, "unverified_source_response");
});

test("No network before close, after cutoff, or when evidence is already archived", async () => {
  let requests = 0;
  const read = () => { requests++; return csv(candidate.expectedUsCloseDate); };
  assert.equal((await run(read, current, () => time("04:59:59"))).status, "awaiting_prior_us_close");
  assert.equal((await run(read, current, () => time("15:00:00"))).status, "not_in_same_day_collection_window");
  const archived = { ...current, candidateClose: { ...current.candidateClose, status: "verified_prior_close_archived" } };
  assert.equal((await run(read, archived)).status, "already_verified_no_probe_needed");
  assert.equal(requests, 0);
});

test("Crossing a collection boundary or changing candidate invalidates the source result", async () => {
  const times = [time("14:59:59"), time("15:00:00")];
  const atCutoff = await run(() => csv(candidate.expectedUsCloseDate), current, () => times.shift());
  assert.equal(atCutoff.status, "recheck_after_window_boundary");
  assert.equal(atCutoff.latestSourceDate, null);
  const fresh = await run(() => csv(candidate.expectedUsCloseDate));
  assert.equal(bindCandidateNdxProbe(current, fresh).ndxProbe.status, "source_contains_required_close");
  assert.equal(bindCandidateNdxProbe({ ...current, alignment: "incomplete_verification" }, fresh).ndxProbe.latestSourceDate, null);
});

test("An explicit official EOD reference neither fills the FRED gap nor establishes availability", async () => {
  let calls = 0;
  const read = async (date) => {
    calls++;
    assert.equal(date, candidate.expectedUsCloseDate);
    return { close: { date, adjustedClose: 123 } };
  };
  const probe = (fetchCsv, clock = () => time("10:00:00")) => probeCandidateNdx(current, { clock, fetchCsv, fetchEod: read });
  const response = await probe(() => csv("2030-11-29"));
  assert.equal(response.status, "source_missing_required_close");
  assert.deepEqual(response.officialEodReference, { status: "official_eod_reference_only",
    close: { date: candidate.expectedUsCloseDate, adjustedClose: 123 }, countsAsPreReceiptFred: false,
    requiresIndependentFredReconciliation: true, requiresSameDayFundEvidence: true });
  assert.equal(bindCandidateNdxProbe({ ...current, alignment: "incomplete_verification" }, response)
    .ndxProbe.officialEodReference.close, null);
  assert.equal((await probe(() => csv(candidate.expectedUsCloseDate))).officialEodReference, undefined);
  assert.equal((await probe(() => csv("2030-11-28"))).officialEodReference.status, "not_a_verified_single_close_gap");
  const times = [time("14:59:58"), time("14:59:59"), time("15:00:00")];
  const late = await probe(() => csv("2030-11-29"), () => times.shift());
  assert.equal(late.status, "recheck_after_window_boundary");
  assert.equal(late.officialEodReference, undefined);
  assert.equal(calls, 2);
});
