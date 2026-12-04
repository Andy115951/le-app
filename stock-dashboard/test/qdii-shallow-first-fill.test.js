const assert = require("node:assert/strict");
const test = require("node:test");
const { previewShallowFirstFills } = require("../lib/qdii-shallow-first-fill");

const start = "2026-12-01";
const rule = { start, drawdownPercent: 1, lookback: 252, tailWait: 22, paydays: [1, 14, 28] };
const southern = { start, ordinaryCents: 7000, budgetCents: 9000, reservePercent: 50, waitSessions: 22 };
const dateFor = (days) => new Date(Date.UTC(2026, 11, 1 + days)).toISOString().slice(0, 10);
const weekday = (date) => ![0, 6].includes(new Date(date).getUTCDay());
const marketBefore = (date, lastPrice) => {
  const rows = Array.from({ length: 400 }, (_, i) => dateFor(i - 378)).filter((day) => weekday(day) && day < date)
    .map((day) => ({ date: day, adjustedClose: 100 }));
  rows.at(-1).adjustedClose = lastPrice;
  return rows;
};
function input({ day = start, lastPrice = 99.5, limitCents = 20000, minOrderCents = 100 } = {}) {
  const market = marketBefore(day, lastPrice), prior = market.at(-1);
  return { rule, southern, market, marketGaps: [], calendar: { calendarVerifiedThrough: "2027-12-31", closedDates: [] },
    asOf: day + "T05:15:00.000Z", captures: [{ capturedAt: day + "T04:00:00.000Z", through: prior.date, hash: "synthetic" }],
    archive: { receipts: [{ recordedAt: day + "T05:00:00.000Z", entry: { date: day, kind: "open",
      limitCents, minOrderCents, priorCloseDate: prior.date, priorClose: lastPrice } }] } };
}

test("threshold equality releases the same lot with no NAV and unchanged DCA priority", () => {
  const report = previewShallowFirstFills(input({ lastPrice: 99 }));
  assert.equal(report.authorizesChange, false);
  const [first, next] = report.lanes;
  assert.equal(first.status, "same_release_no_timing_difference");
  assert.equal(first.sameReleaseForLot, true);
  assert.deepEqual(first.firstFillsCents, { earliest: 9000, shallowOne: 9000 });
  assert.equal(next.status, "awaiting_funding_date");
});

test("an intended wait can change a fill, be absorbed by quota or fall below the minimum", () => {
  const [wide, tight, minimum] = [input(), input({ limitCents: 10000 }), input({ minOrderCents: 5000 })]
    .map((params) => previewShallowFirstFills(params).lanes[0]);
  assert.equal(wide.status, "wait_changes_first_fill");
  assert.deepEqual(wide.firstFillsCents, { earliest: 9000, shallowOne: 4500 });
  assert.equal(tight.status, "wait_does_not_change_first_fill");
  assert.equal(tight.sameReleaseForLot, false);
  assert.deepEqual(tight.firstFillsCents, { earliest: 3000, shallowOne: 3000 });
  assert.deepEqual(minimum.firstFillsCents, { earliest: 9000, shallowOne: 0 });
});

test("a missing earlier receipt stops the prefix; verified closures can align two nominal dates", () => {
  const params = input({ day: "2026-12-14" });
  assert.deepEqual(previewShallowFirstFills(params).firstGap, { date: start, reason: "missing_pre_cutoff_fund_receipt" });
  const closures = Array.from({ length: 13 }, (_, i) => dateFor(i)).filter(weekday)
    .map((date) => ({ recordedAt: date + "T04:00:00.000Z", entry: { date, kind: "closed" } }));
  params.archive.receipts.unshift(...closures);
  const report = previewShallowFirstFills(params);
  assert.equal(report.distinctModeledFundingDates, 1);
  assert.deepEqual(report.lanes.slice(0, 2).map(({ modeledFundingDate }) => modeledFundingDate), ["2026-12-14", "2026-12-14"]);
  assert.equal(report.lanes[0].netHeadroomCents, 13000);
});

test("the prior close must have an original pre-receipt witness; no later capture repairs it", () => {
  const params = input();
  params.captures[0].capturedAt = start + "T05:10:00.000Z";
  const report = previewShallowFirstFills(params);
  assert.equal(report.distinctModeledFundingDates, 0);
  assert.deepEqual(report.firstGap, { date: start, reason: "missing_pre_cutoff_market_capture" });
  params.captures[0].capturedAt = start + "T04:00:00.000Z";
  params.archive.receipts[0].entry.priorClose += 1;
  assert.equal(previewShallowFirstFills(params).firstGap.reason, "prior_official_close_unverified");
});

test("a candidate day without a receipt is not a verified dealing day", () => {
  const params = input();
  params.archive.receipts = [];
  const report = previewShallowFirstFills(params);
  assert.equal(report.status, "awaiting_verified_fund_receipt");
  assert.equal(report.distinctModeledFundingDates, 0);
  params.asOf = "2026-11-30T08:00:00.000Z";
  assert.equal(previewShallowFirstFills(params).status, "awaiting_start");
});
