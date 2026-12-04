const test = require("node:test");
const assert = require("node:assert/strict");
const { priceQueueBasisTransfer, auditDay28BasisTransfer } = require("../lib/top-up-day28-basis-transfer");

const capacity = [1, 2, 3].map((day, index) => ({
  date: "2020-01-0" + day, index, headroom: 4000, minOrderCents: 100
}));
const prices = (values) => new Map(capacity.map(({ date }, i) => [date, values[i]]));
const protocol = { purchaseFeeBps: 0, reservePercent: 50 };

test("reprice the actual proxy-optimal ledger even when fund valuation favors the opposite action", () => {
  const result = priceQueueBasisTransfer({ capacity, deposits: [{ index: 0 }], lot: 4000, maxLag: 1, protocol,
    basis: { usdPrice: prices([100, 90, 100]), fund: prices([100, 110, 100]) }, depths: [0] });
  assert.equal(result.investedCents, 4000);
  assert.deepEqual(result.schedules.usdPrice.lags, [1]);
  assert.deepEqual(result.schedules.fund.lags, [0]);
  assert.equal(result.schedules.usdPrice.filledDaysDifferentFromNavOptimum, 2);
  assert.ok(Math.abs(result.schedules.usdPrice.edgeVsEarliestPercent.usdPrice - 100 / 18) < 1e-8);
  assert.ok(Math.abs(result.schedules.usdPrice.edgeVsEarliestPercent.fund + 100 / 22) < 1e-8);
  assert.equal(result.schedules.fund.edgeVsEarliestPercent.fund, 0);
  assert.equal(result.releasePrecision.requestedWaits, 0);
  assert.equal(result.controls.nearHigh.fundEdgePercent, result.schedules.usdPrice.edgeVsEarliestPercent.fund);
});

test("undoing a correct wait ties earliest, but a one-day late release can lose", () => {
  const result = priceQueueBasisTransfer({ capacity, deposits: [{ index: 0 }], lot: 4000, maxLag: 1, protocol,
    basis: { fund: prices([100, 90, 120]) } });
  const { requestedWaits, cancelWaits, adjacentRelease } = result.releasePrecision;
  assert.equal(requestedWaits, 1);
  assert.equal(cancelWaits.minimumToTieOrLose, 1);
  assert.equal(cancelWaits.minimumToLose, null);
  assert.equal(adjacentRelease.minimumToLose, 1);
  assert.deepEqual(adjacentRelease.deviationsWithUnmatchedPrincipal, []);
});

test("masked fills tie in all valuations; an unfilled baseline has no result", () => {
  const input = { deposits: [{ index: 0 }], lot: 4000, maxLag: 1, protocol,
    basis: { usdPrice: prices([100, 90, 100]), fund: prices([100, 110, 100]) } };
  const check = (first, second) => priceQueueBasisTransfer({ ...input, capacity: capacity.map((row, i) =>
    ({ ...row, headroom: [first, second, 0][i] })) });
  const masked = check(0, 4000);
  assert.equal(masked.schedules.usdPrice.filledDaysDifferentFromEarliest, 0);
  assert.equal(masked.schedules.usdPrice.edgeVsEarliestPercent.fund, 0);
  assert.equal(check(0, 1000).status, "unmatched_earliest_principal");
});

test("never delete an interior dealing day to force a valuation match", () => {
  const market = capacity.map(({ date }) => ({ date, adjustedClose: 100 }));
  const rows = capacity.map((row) => ({ ...row, nav: 100 }));
  const rates = [{ date: rows.at(-1).date, cnyPerUsd: 7 }];
  assert.throws(() => auditDay28BasisTransfer({ market, rows, rates, protocol, gross: [market[0], market[2]] }),
    /Missing a modeled dealing session/);
});
