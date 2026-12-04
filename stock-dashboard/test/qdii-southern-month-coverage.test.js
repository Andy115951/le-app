const test = require("node:test");
const assert = require("node:assert/strict");
const { buildSouthernMonthCoverage } = require("../lib/qdii-southern-month-coverage");
const { defaultPriorCloseCalendar: calendar } = require("../lib/qdii-prior-close");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const item = (date, kind, terms = {}) => ({ entry: { date, kind, ...terms } });
const report = (asOf, receipts = [], extra = {}) => buildSouthernMonthCoverage({
  month: "2026-12", asOf, protocol, calendar, archive: { receipts }, ...extra
});
const row = (coverage, date) => coverage.dates.find((value) => value.date === date);

test("pre-start month report never infers fund closures or availability from the calendar", () => {
  const asOf = "2026-11-30T09:30:00.000Z";
  const closure = item("2026-12-25", "closed");
  const coverage = report(asOf, [closure]);
  assert.equal(coverage.nextChannelCheck, "2026-12-01");
  assert.equal(row(coverage, "2026-12-01").expectedPriorUsClose, "2026-11-30");
  assert.equal(row(coverage, "2026-12-24").nasdaq, "scheduled_session");
  assert.equal(row(coverage, "2026-12-25").state, "verified_closed_receipt");
  assert.equal(row(coverage, "2026-12-26").state, "weekend");
  assert.equal(row(coverage, "2026-12-28").expectedPriorUsClose, "2026-12-24");
  assert.equal(coverage.countByState.future_channel_unverified, 22);
  assert.equal(coverage.firstMissingPastCutoff, null);
  assert.equal(coverage.writesReceipt, false);
  assert.equal(row(report(asOf), "2026-12-25").state, "future_channel_unverified");
  assert.equal(row(report(asOf, [item("2026-12-25", "open")]), "2026-12-25").state,
    "open_receipt_conflicts_with_nasdaq_calendar");
});

test("distinguish a missing cutoff receipt from a repairable NAV gap on an archived open date", () => {
  const receipts = [item("2026-12-01", "open", { cutoffLocal: "14:20" }), item("2026-12-02", "open"), item("2026-12-02", "nav")];
  const before = report("2026-12-03T06:55:00.000Z", receipts);
  assert.equal(row(before, "2026-12-03").state, "check_same_day_channel");
  assert.equal(before.nextChannelCheck, "2026-12-03");
  const after = report("2026-12-03T07:00:00.000Z", receipts);
  assert.equal(after.today, "2026-12-03");
  assert.equal(after.firstMissingPastCutoff, "2026-12-03");
  assert.equal(after.nextChannelCheck, "2026-12-04");
  assert.deepEqual(after.pendingNavDates, ["2026-12-01"]);
  assert.equal(row(after, "2026-12-01").archivedCutoffLocal, "14:20");
  assert.equal(row(after, "2026-12-02").state, "verified_open_and_nav_receipts");
  assert.equal(row(report("2026-12-01T07:00:00.000Z", [receipts[0]]), "2026-12-01").state, "verified_open_nav_not_due");
});

test("a truncated source prefix is unknown, not proof of days missed after cutoff", () => {
  const firstUnarchived = { date: "2026-12-02", kind: "open" };
  const coverage = report("2026-12-03T07:00:00.000Z", [], {
    archive: { firstUnarchived, receipts: [item("2026-12-01", "open")] }
  });
  assert.equal(coverage.sourcePrefixComplete, false);
  assert.deepEqual(coverage.firstUnarchived, firstUnarchived);
  assert.equal(row(coverage, "2026-12-02").state, "receipt_prefix_unverified");
  assert.deepEqual(coverage.pendingNavDates, ["2026-12-01"]);
  assert.equal(coverage.firstMissingPastCutoff, null);
  assert.equal(coverage.nextChannelCheck, null);
  assert.throws(() => report(coverage.asOf, [], { month: "2026-13" }), /YYYY-MM/);
  assert.equal(report(coverage.asOf, [], { month: "2028-01" }).nextChannelCheck, null);
});
