const test = require("node:test");
const assert = require("node:assert/strict");
const { buildQdiiCollectionChain } = require("../lib/qdii-collection-chain");

const today = "2030-12-04", prior = "2030-12-03";
const protocol = { id: "synthetic-fund", start: today };
const market = [{ date: prior, adjustedClose: 100 }];
const checked = { waitingForConfirmedCloses: [] };
const asOf = "2030-12-04T05:00:00.000Z";
const ready = { capturedAt: "2030-12-04T04:30:00.000Z", through: prior, status: "verified_saved_inputs" };
const receipt = (recordedAt) => ({ recordedAt, entry: { kind: "open", date: today, priorCloseDate: prior,
  priorClose: 100, cutoffLocal: "14:00" } });
const run = (overrides = {}) => buildQdiiCollectionChain({ protocol, archive: { receipts: [] }, market, checked, today,
  nowLocal: "13:00", priorClose: { status: "available", expectedDate: prior }, todayAction: "check_channel_cutoff_and_capture",
  captureHistory: [ready], ...overrides });

test("Before an opening receipt, a checked close still needs its original saved inputs", () => {
  assert.equal(run().status, "verify_fund_availability_and_actual_cutoff");
  assert.equal(run().confirmedChannelCutoffLocal, null);
  assert.equal(run({ captureHistory: undefined }).status, "verify_saved_market_inputs");
  assert.equal(run({ captureHistory: [{ ...ready, status: "no_archive" }] }).status, "archive_prior_close_before_opening_receipt");
  const missingClose = run({ checked: { waitingForConfirmedCloses: ["2030-12-02"] } });
  assert.equal(missingClose.status, "archive_prior_close_before_opening_receipt");
  assert.equal(missingClose.earlierCloseGap, "2030-12-02");
});

test("A single saved index snapshot can be timely for one fund but too late for another", () => {
  const recorded = (stamp, extra = {}) => run({ todayAction: "availability_recorded",
    archive: { receipts: [receipt(stamp)] }, ...extra });
  const first = recorded("2030-12-04T04:00:00.000Z");
  const second = recorded(asOf);
  assert.equal(first.currentAvailability, "open");
  assert.equal(first.status, "recorded_opening_has_fred_link_gap");
  assert.deepEqual(first.firstOpenFredLinkGap, { date: today, reason: "no_pre_receipt_capture" });
  assert.equal(first.canBackdateOpening, false);
  assert.equal(second.status, "opening_linked_to_fred_inputs");
  assert.equal(second.firstOpenFredLinkGap, null);
  assert.equal(second.channelCutoffElapsed, false);
  assert.equal(recorded(asOf, { nowLocal: "14:00" }).channelCutoffElapsed, true);
  assert.equal(recorded(asOf, { priorClose: { status: "prior_close_not_available", expectedDate: today } }).status,
    "opening_prior_calendar_not_reconciled");
});

test("Pending NAV or a broken fund archive cannot fabricate an opening or a missing capture", () => {
  const out = run({ archive: { receipts: [receipt(asOf)], firstUnarchived: { date: today, kind: "nav" } },
    todayAction: "archive_prefix_unverified" });
  assert.equal(out.currentAvailability, "unverified");
  assert.equal(out.fredLinkAuditAvailable, false);
  assert.equal(out.firstOpenFredLinkGap, null);
  assert.equal(out.createsScore, false);
});
