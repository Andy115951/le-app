const test = require("node:test");
const assert = require("node:assert/strict");
const { studyQdiiShallowAlertTransfer } = require("../lib/qdii-shallow-alert-transfer");
const { reserveAtArrival, studyQdiiShallowAlertFractions } = require("../lib/qdii-shallow-alert-fractions");

const date = (i) => new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10);

function study(minimums) {
  const market = [100, ...Array(8).fill(92), 88, ...Array(37).fill(78)].map((adjustedClose, i) =>
    ({ date: date(i), adjustedClose }));
  const rows = market.slice(1).map(({ date: day, adjustedClose }, i) => ({ date: day, nav: adjustedClose,
    minOrderCents: minimums(i + 1), grossCents: 4000, priorCloseDate: market[i].date, deposit: i === 0 }));
  const protocol = { reservePercent: 50, waitSessions: 22, ordinaryCents: 0, purchaseFeeBps: 0 };
  const report = studyQdiiShallowAlertTransfer({ market, rows, protocol, from: market[0].date,
    capacityMode: "announced", lotSizes: [4000] });
  return studyQdiiShallowAlertFractions({ rows, protocol, report }).lots[4000];
}

test("The receipt guard rejects a subminimum positive tranche but allows a single full order", () => {
  const from = { principal: 4000, minOrderCents: 100, lag: 1 };
  assert.equal(reserveAtArrival({ ...from, reservePercent: 2 }), 0);
  assert.equal(reserveAtArrival({ ...from, reservePercent: 98 }), 0);
  assert.equal(reserveAtArrival({ ...from, reservePercent: 3 }), 3);
  assert.equal(reserveAtArrival({ ...from, reservePercent: 100 }), 100);
  assert.equal(reserveAtArrival({ ...from, reservePercent: 2, lag: 0 }), 2);
});

test("A known minimum failure is excluded in the raw grid, and switches to earliest in the guarded grid", () => {
  const lot = study(() => 100);
  const x = lot.minimumAware.byCapacity.announced;
  assert.equal(lot.originalMatched, 1);
  assert.equal(lot.unguarded.byCapacity.announced.commonWindows, 0);
  assert.equal(lot.minimumAware.droppedForIncompleteGrid, 0);
  assert.equal(x.byFraction.length, 101);
  assert.equal(x.byFraction[1].pathsUsingEarliestFallback, 6);
  assert.equal(x.byFraction[1].weakestOffsetPercent, 0);
  assert.equal(x.bestAllOffsets, 100);
  assert.equal(x.bestAllOffsetsOmitBest, null);
  assert.ok(x.adaptiveHindsightWorstArrivalPercent > 0);
});

test("A later minimum raise is not used as an arrival signal and can still break pairing", () => {
  const lot = study((i) => i < 10 ? 100 : 1000);
  const x = lot.minimumAware.byCapacity.announced;
  assert.equal(x.byFraction[5].pathsUsingEarliestFallback, 0);
  assert.equal(x.byFraction[5].unmatchedWindows, 1);
  assert.equal(x.commonWindows, 0);
  assert.equal(x.bestOnTime, null);
  assert.equal(x.adaptiveHindsightWorstArrivalPercent, null);
});
