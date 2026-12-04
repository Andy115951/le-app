const test = require("node:test");
const assert = require("node:assert/strict");
const { buildCapacityCollection } = require("../lib/qdii-southern-capacity-collection");
const { makeReceipt } = require("../lib/qdii-southern-shadow");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const protocol = require("../research-protocols/qdii-southern-capacity-forward-v1.json");

function setup(asOf) {
  const receipts = [];
  const market = [{ date: "2026-11-30", adjustedClose: 100 }, { date: "2026-12-01", adjustedClose: 98 },
    { date: "2026-12-02", adjustedClose: 99 }].filter(({ date }) => date < asOf.slice(0, 10));
  const captures = market.map(({ date }, i) => ({
    through: date, capturedAt: new Date(Date.parse(date) + 27 * 3600000).toISOString()
  })).filter(({ capturedAt }) => capturedAt <= asOf);
  return { protocol, southern, market, archive: { receipts, archivedReceipts: 0 }, asOf, captures,
    calendar: { calendarVerifiedThrough: "2027-12-31", closedDates: [] }, missingMarketCloses: [] };
}

function open(input) {
  const entry = { kind: "open", date: "2026-12-02", shareCode: "021000", cutoffLocal: "14:30",
    limitCents: 20000, minOrderCents: 100, priorCloseDate: "2026-12-01", priorClose: 98 };
  input.archive = { receipts: [makeReceipt({ protocol: southern, receipts: [], entry, recordedAt: "2026-12-02T04:00:00.000Z" })],
    archivedReceipts: 1 };
}

test("The pre-start checklist names the first prior close without claiming a channel cutoff", () => {
  const r = buildCapacityCollection(setup("2026-12-01T04:00:00.000Z"));
  assert.equal(r.status, "awaiting_start");
  assert.equal(r.nextCandidate.date, "2026-12-02");
  assert.equal(r.nextCandidate.expectedPriorUsClose, "2026-12-01");
  assert.equal(r.nextCandidate.priorCloseStatus, "awaiting_prior_us_close");
  assert.equal(r.nextCandidate.verifiedChannelCutoff, null);
  assert.equal(r.nextCandidate.calendarPlanningOnly, true);
  assert.equal(r.createsReceipt, false);
});

test("Today's ready archive still requires channel review, and an open receipt with no NAV is not a missed cutoff", () => {
  const input = setup("2026-12-03T04:00:00.000Z");
  open(input);
  const r = buildCapacityCollection(input);
  assert.deepEqual(r.publishedNavStillNeeded, { count: 1, earliest: "2026-12-02" });
  assert.equal(r.blockingGap, null);
  assert.equal(r.status, "needs_same_day_channel_review");
  assert.equal(r.current.marketArchiveReady, true);
  assert.equal(r.current.verifiedChannelCutoff, null);
  assert.equal(r.nextCandidate.date, r.today);
});

test("A late FRED capture or a past receipt gap is not represented as recoverable or moved to a new start", () => {
  const input = setup("2026-12-03T04:00:00.000Z");
  const noReceipt = buildCapacityCollection(input);
  assert.deepEqual(noReceipt.blockingGap, { date: "2026-12-02", reason: "missing_receipt_after_recording_window", canBackfill: false });
  open(input);
  input.captures[1].capturedAt = "2026-12-02T04:00:01.000Z";
  const late = buildCapacityCollection(input);
  assert.deepEqual(late.blockingGap, { date: "2026-12-02", reason: "no_verified_market_witness_at_receipt", canBackfill: false });
  assert.equal(late.status, "blocked_by_unrepairable_chronology");
  assert.equal(late.nextCandidate.wouldLeaveEarlierGap, true);
  assert.equal(late.scoresReturns, false);
});
