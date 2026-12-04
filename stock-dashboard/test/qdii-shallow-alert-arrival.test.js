const test = require("node:test");
const assert = require("node:assert/strict");
const { studyQdiiShallowAlertTransfer } = require("../lib/qdii-shallow-alert-transfer");
const { studyQdiiShallowAlertArrival } = require("../lib/qdii-shallow-alert-arrival");

const day = (i) => new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10);
const approximately = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

function replay(prices, { cap = () => 4000, closed = [] } = {}) {
  const market = prices.map((adjustedClose, i) => ({ date: day(i), adjustedClose }));
  const rows = market.slice(1).flatMap(({ date, adjustedClose }, i) => closed.includes(i + 1) ? [] : [{
    date, nav: adjustedClose, priorCloseDate: market[i].date, grossCents: cap(i + 1), minOrderCents: 1, deposit: i === 0
  }]);
  const protocol = { reservePercent: 50, waitSessions: 22, ordinaryCents: 0, purchaseFeeBps: 0 };
  const report = studyQdiiShallowAlertTransfer({ market, rows, protocol, from: market[0].date,
    capacityMode: "announced", lotSizes: [4000] });
  return studyQdiiShallowAlertArrival({ rows, protocol, report }).lots[4000];
}

test("Late funding skips a released tail, and separately accounts for the price of arriving later", () => {
  const lot = replay([100, 92, 91, 89, 83, ...Array(32).fill(88)], { closed: [3] });
  const event = lot.events[0];
  assert.equal(event.releaseLag, 1);
  approximately(event.paths.announced[0].edgePercent, 50 * (91 / 83 / 1.001 - 1));
  assert.equal(event.paths.announced[1].edgePercent, 0);
  assert.equal(event.paths.announced[1].changedFills, false);
  approximately(event.paths.announced[1].arrivalAlonePercent, 100 * (91 / 83 - 1));
  assert.equal(lot.summary.announced.byOffset[1].releaseAlreadyReached, 1);
  assert.equal(lot.summary.announced.worstOneDelayedArrivalPercent, 0);
});

test("An arrival five openings late never starts a fresh deadline or moves the shared mark", () => {
  const prices = [100, ...Array(36).fill(92)];
  prices[24] = 91;
  const event = replay(prices).events[0];
  assert.equal(event.releaseLag, 22);
  assert.equal(event.markDate, day(29));
  approximately(event.paths.announced[5].edgePercent, 50 * (92 / 91 / 1.001 - 1));
});

test("A late path failing capacity cannot improve another offset's score by changing its denominator", () => {
  const lot = replay([100, 89, ...Array(33).fill(89)], { cap: (i) => i >= 2 && i <= 5 ? 1000 : 0 });
  assert.equal(lot.originalMatched, 1);
  assert.equal(lot.droppedForIncompletePaths, 1);
  assert.equal(lot.summary.announced.byOffset[0].unmatchedInMode, 0);
  assert.equal(lot.summary.announced.byOffset[5].unmatchedInMode, 1);
  assert.equal(lot.summary.announced.byOffset[0].edgeVsSameArrivalEarliestPercent, null);
  assert.equal(lot.summary.uncapped.matchedWindows, 0);
});
