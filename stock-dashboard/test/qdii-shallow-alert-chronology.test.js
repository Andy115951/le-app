const test = require("node:test");
const assert = require("node:assert/strict");
const { lagBeforeAlert, studyQdiiShallowAlertChronology } = require("../lib/qdii-shallow-alert-chronology");
const { studyQdiiShallowAlertTransfer } = require("../lib/qdii-shallow-alert-transfer");

const day = (i) => new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10);
const historical = (alert, mark, available, releaseLag) => ({ alert: day(alert), markDate: day(mark),
  availableDate: available === null ? null : day(available), releaseLag });

test("Blind duration ignores same-date, unavailable, and future evidence and weights independent blocks equally", () => {
  const history = [historical(1, 8, 10, 2), historical(6, 13, 15, 4), historical(17, 21, 23, 6),
    historical(24, 29, 31, 9), historical(32, 38, 40, 22), historical(41, 49, null, 22)];
  assert.deepEqual(lagBeforeAlert(history, day(31)), { trainingBlocks: 2, fixedLag: null });
  assert.deepEqual(lagBeforeAlert(history, day(40)), { trainingBlocks: 3, fixedLag: 6 });
  assert.deepEqual(lagBeforeAlert(history, day(50)), { trainingBlocks: 4, fixedLag: 10 });
});

test("A half-day rounding tie chooses the shorter wait without using prior returns", () => {
  const history = [historical(1, 7, 9, 1), historical(10, 15, 17, 2), historical(18, 23, 25, 3), historical(26, 31, 33, 4)];
  assert.deepEqual(lagBeforeAlert(history, day(40)), { trainingBlocks: 4, fixedLag: 2 });
});

function study(lags, { capLastWindow = false } = {}) {
  const prices = lags.flatMap((lag, i) => {
    const peak = 100 + i * 10;
    return [peak, ...Array(lag).fill(0.92 * peak), 0.89 * peak, ...Array(31).fill(0.91 * peak)];
  });
  const market = prices.map((adjustedClose, i) => ({ date: day(i), adjustedClose }));
  const rows = market.slice(1).map(({ date, adjustedClose }, i) => ({ date, nav: adjustedClose / 100,
    priorCloseDate: market[i].date, grossCents: 5000, minOrderCents: 100, deposit: i === 0 }));
  const protocol = { reservePercent: 50, waitSessions: 22, ordinaryCents: 0, purchaseFeeBps: 0 };
  if (capLastWindow) {
    const start = rows.length - (lags.at(-1) + 31);
    for (let i = start; i < rows.length; i++) rows[i].grossCents = i < start + 2 ? 2000 : 0;
  }
  const report = studyQdiiShallowAlertTransfer({ market, rows, protocol, from: market[0].date,
    capacityMode: "announced", lotSizes: [4000] });
  return studyQdiiShallowAlertChronology({ rows, protocol, report }).lots[4000];
}

test("Replay matches the original candidate and adding a later round cannot select a new earlier blind wait", () => {
  const first = study([1, 2, 3, 5]);
  const extended = study([1, 2, 3, 5, 10]);
  assert.equal(first.insufficientHistory, 3);
  assert.equal(first.unmatchedControl, 0);
  assert.equal(first.events[3].fixedLag, 2);
  assert.equal(first.events[3].releaseLag, 5);
  assert.ok(first.events[3].comparisons.announced.versusFixedPoints > 0);
  assert.equal(first.summary.announced.matchedWindows, 1);
  assert.equal(extended.summary.announced.matchedWindows, 2);
  assert.deepEqual(first.events, extended.events.slice(0, 4));
});

test("An incomplete blind fill is not counted as a tie and does not enter the common sample", () => {
  const lot = study([2, 2, 2, 1], { capLastWindow: true });
  assert.equal(lot.originalMatched, 4);
  assert.equal(lot.events[3].fixedLag, 2);
  assert.equal(lot.events[3].comparisons.announced, null);
  assert.equal(lot.unmatchedControl, 1);
  assert.equal(lot.summary.announced.matchedWindows, 0);
  assert.equal(lot.summary.uncapped.matchedWindows, 0);
});
