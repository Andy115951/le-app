import assert from "node:assert/strict";
import test from "node:test";
import { rankCapturedVxn, summarizeCapturedRanks } from "../lib/vxn-local-rank.mjs";

const expectedDate = "2030-11-29", dates = [];
for (let cursor = Date.parse(expectedDate); dates.length < 510; cursor -= 86400000) {
  const day = new Date(cursor);
  if ([1, 2, 3, 4, 5].includes(day.getUTCDay())) dates.unshift(day.toISOString().slice(0, 10));
}
const market = dates.map((date) => ({ date }));
const calendar = { from: dates[0], through: expectedDate, closedDates: [] };
const observations = dates.map((date, i) => ({ date, value: i < 509 ? 10 : 20 }));
const compute = (input = {}) => rankCapturedVxn({ expectedDate, market, calendar, observations, ...input });

test("both lags rank exactly the target close against its own prior 504 sessions", () => {
  assert.deepEqual(compute(), { status: "ranked_from_cutoff_snapshot", expectedDate, observedOn: expectedDate, lagSessions: 0,
    high: true, percentile: 100, observations: 504 });
  const fallback = compute({ observations: observations.slice(0, -1) });
  assert.equal(fallback.lagSessions, 1);
  assert.equal(fallback.percentile, 0);
  assert.equal(fallback.observations, 504);
  assert.equal(compute({ observations: observations.slice(0, -2) }).status, "snapshot_not_latest_or_one_session_back");
});

test("a missing Nasdaq session and missing VXN warmup are different blockers", () => {
  assert.equal(compute({ market: market.slice(0, -1) }).status, "waiting_for_verified_ndx_session");
  assert.equal(compute({ market: market.slice(0, 200).concat(market.slice(201)) }).status, "ndx_lookback_calendar_unverified");
  assert.equal(compute({ calendar: { ...calendar, from: dates[10] } }).status, "ndx_lookback_calendar_unverified");
  assert.equal(compute({ observations: observations.slice(-455) }).observations, 454);
  const insufficient = compute({ observations: observations.slice(-454) });
  assert.equal(insufficient.status, "insufficient_vxn_history_in_captured_file");
  assert.equal(insufficient.observations, 453);
});

const recordDay = "2030-12-02", cutoffIso = "2030-12-02T06:00:00.000Z";
const capture = (id, time, seen = expectedDate) => ({ id, date: recordDay, expectedVxnObservationDay: expectedDate,
  capturedAt: `2030-12-02T${time}:00.000Z`, latestVxnObservationDay: seen });

test("rank selection does not choose a later CSV to repair the first usable snapshot", () => {
  const input = { market, calendar, pairs: [{ date: recordDay, priorCloseDate: expectedDate, cutoffIso }],
    readObservations: ({ id }) => id === "short" ? observations.slice(-2) : observations };
  const result = summarizeCapturedRanks({ ...input, captures: [capture("full", "05:00"), capture("short", "04:00"),
    capture("late", "06:00")] });
  assert.equal(result.rankedDays, 0);
  assert.equal(result.details[0].captureId, "short");
  assert.equal(result.details[0].status, "insufficient_vxn_history_in_captured_file");
  const fallback = summarizeCapturedRanks({ ...input, captures: [capture("old", "05:00", dates.at(-2)), capture("late", "06:00")],
    readObservations: () => observations.slice(0, -1) });
  assert.equal(fallback.rankedWithOneSessionBuffer, 1);
  assert.equal(fallback.details[0].captureId, "old");
  assert.equal(fallback.authorizesChange, false);
});
