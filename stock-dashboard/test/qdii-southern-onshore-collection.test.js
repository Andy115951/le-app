const test = require("node:test");
const assert = require("node:assert/strict");
const { buildOnshoreCollection } = require("../lib/qdii-southern-onshore-collection");
const { buildSzseOnshoreArchive } = require("../lib/szse-onshore-cutoff-receipt");

const day = "2030-03-05", prior = "2030-03-04";
const time = (clock, date = day) => `${date}T${clock}.000Z`;
const config = {
  southern: { start: day }, calendar: { calendarVerifiedThrough: "2030-12-31", closedDates: [] },
  market: [{ date: prior, adjustedClose: 100 }], checkedMarket: { waitingForConfirmedCloses: [] }
};
const archive = (...receipts) => ({ receipts, archivedReceipts: receipts.length });
const open = (cutoffLocal = "15:00", recordedAt = time("05:20:00")) => ({ recordedAt,
  entry: { kind: "open", date: day, cutoffLocal, priorCloseDate: prior, priorClose: 100 } });
const quote = buildSzseOnshoreArchive({ requestStartedAt: time("05:24:29"), receivedAt: time("05:24:30"), body: JSON.stringify({
  code: "0", data: { code: "159941", groupId: 8, marketTime: `${day} 13:24:28`, now: "9.90", close: "10.00",
    picupdata: [["13:24", "9.90", "9.91", "0.1", "1", 30]] }
}) });
const report = (clock, records = archive(), rawQuotes = [], more = {}) => buildOnshoreCollection({
  ...config, archive: records, rawQuotes, asOf: time(clock), ...more });

test("Onshore collection calendar nominates the start date without claiming the fund is open", () => {
  const result = report("06:00:00", archive(), [], { asOf: time("06:00:00", prior) });
  assert.equal(result.state, "awaiting_start");
  assert.equal(result.nextCandidate.date, day);
  assert.equal(result.nextCandidate.opensAt, time("05:15:00"));
  assert.equal(result.nextCandidate.expectedUsPriorClose, prior);
  assert.equal(result.today.fundReceipt, "missing");
});

test("Onshore collection distinguishes missing inputs from a paired date that is not yet priced", () => {
  assert.equal(report("05:14:59").state, "before_sampling_window");
  assert.equal(report("05:25:00").state, "need_quote_and_fund_receipt");
  assert.equal(report("05:25:00", archive(open())).state, "need_onshore_quote");
  assert.equal(report("05:25:00", archive(), [quote]).state, "need_fund_open_receipt");
  const result = report("05:25:00", archive(open()), [quote]);
  assert.equal(result.state, "timely_pair_awaiting_valuation");
  assert.equal(result.today.bothReceivedBy, quote.receivedAt);
  assert.ok(!Object.hasOwn(result, "returns"));
  const gap = report("05:25:00", archive(open()), [quote], { checkedMarket: { waitingForConfirmedCloses: [prior] } });
  assert.equal(gap.state, "timely_pair_awaiting_market_reconciliation");
});

test("Earlier dealing cutoff and later fund receipts cannot be backfilled by a timely ETF quote", () => {
  assert.equal(report("05:25:00", archive(open("13:15", time("04:22:00"))), [quote]).state,
    "fund_cutoff_precedes_sampling_window");
  const actual = report("05:25:00", archive(open("13:24")), [quote]);
  assert.equal(actual.state, "missed_sampling_window_no_backfill");
  assert.equal(actual.today.eligibleQuotes, 0);
  assert.equal(actual.nextCandidate.date, "2030-03-06");
  const late = report("05:32:00", archive(open("15:00", time("05:31:00"))), [quote]);
  assert.equal(late.today.fundReceipt, "late_for_research");
  assert.equal(late.today.bothReceivedBy, null);
  const closed = { entry: { kind: "closed", date: day }, recordedAt: time("04:00:00") };
  assert.equal(report("05:25:00", archive(closed), [quote]).state, "verified_fund_closed");
});
