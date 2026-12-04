const assert = require("node:assert/strict");
const test = require("node:test");
const { priceCutoffLot, compareCutoffVariants } = require("../lib/top-up-short-execution");

const protocol = { waitSessions: 22, reservePercent: 50, budgetCents: 400, purchaseFeeBps: 0 };
const days = Array.from({ length: 23 }, (_, index) => ({ index, nav: [100, 80, 120][index] ?? 100, headroom: 400, minOrderCents: 100 }));

test("a missed cutoff changes the actual decision inputs without changing the common mark", () => {
  const calls = [];
  const row = priceCutoffLot(days, (window) => {
    assert.equal(window.length, 5);
    calls.push(window[0].index);
    return window[0].index === 0 ? 1 : 0;
  }, protocol);
  assert.deepEqual(calls, [0, 1]);
  assert.deepEqual(row.effects, { timelySignal: 12.5, lateSignal: 0, missedCutoff: 25,
    missedCutoffWithSignal: 12.5, interaction: -12.5 });
  assert.deepEqual(row.cashDays, { timelySignal: 0.5, lateSignal: 0, missedCutoff: 1, missedCutoffWithSignal: 0.5 });
  assert.equal(row.timelySignalChangesFills, true);
  assert.equal(row.cutoffChangesFills, true);
});

test("the queue can mask both release rules if the first dealing day has no extra capacity", () => {
  const result = priceCutoffLot(days.map((row) => ({ ...row, headroom: row.index ? 400 : 0 })),
    (window) => window[0].index === 0 ? 1 : 0, protocol);
  assert.equal(result.timelySignalChangesFills, false);
  assert.equal(result.cutoffChangesFills, false);
  assert.ok(Object.values(result.effects).every((edge) => edge === 0));
});

test("insufficient capacity or a below-minimum tail cannot contribute a partial return", () => {
  const noCapacityAfterToday = days.map((row) => ({ ...row, headroom: row.index ? 0 : 400 }));
  assert.equal(priceCutoffLot(noCapacityAfterToday, () => 0, protocol), null);
  const highMinimum = days.map((row) => ({ ...row, minOrderCents: 250, headroom: row.index === 0 ? 400 : 200 }));
  assert.equal(priceCutoffLot(highMinimum, () => 1, protocol), null);
  assert.throws(() => priceCutoffLot(days.slice(1), () => 1, protocol), /shared mark/);
});

test("perfect veto restores only the signal loss, while other lags can add further value", () => {
  const base = priceCutoffLot(days, () => 2, protocol);
  const { frontier, ...unchanged } = priceCutoffLot(days, () => 2, protocol, { includeFrontier: true });
  assert.deepEqual(unchanged, base);
  assert.equal(frontier.timely.perfectOneDayVsEarliestPoints, 12.5);
  assert.equal(frontier.timely.perfectFiveDayVsEarliestPoints, 12.5);
  assert.equal(frontier.timely.signalVsEarliestPoints, base.effects.timelySignal);
  assert.equal(frontier.timely.perfectVetoVsEarliestPoints, 0);
  assert.equal(frontier.timely.gainFromOtherLagsAfterVetoPoints, 12.5);
  assert.ok(Math.abs(frontier.timely.gainFromPerfectVetoPoints + base.effects.timelySignal) < 1e-8);
  assert.equal(frontier.bestLateVsTimelyEarliestPoints, 25);
  assert.equal(frontier.irrecoverableLateLoss, false);
});

test("late options cannot restore a cheaper first close or compare a partially deployed lag", () => {
  const options = { includeFrontier: true };
  const alreadyRose = days.map((row) => ({ ...row, nav: row.index === 0 ? 80 : 100 }));
  const { frontier } = priceCutoffLot(alreadyRose, () => 0, protocol, options);
  assert.equal(frontier.bestLateVsTimelyEarliestPoints, -20);
  assert.equal(frontier.irrecoverableLateLoss, true);
  assert.equal(frontier.late.perfectFiveDayVsEarliestPoints, 0);
  const earlyOnly = days.map((row) => ({ ...row, headroom: row.index < 2 ? 400 : 0 }));
  assert.equal(priceCutoffLot(earlyOnly, () => 0, protocol, options).frontier, null);
});

test("challenger comparison uses matched cutoff outcomes and removes one wait without removing its principal", () => {
  const waitOne = priceCutoffLot(days, () => 1, protocol);
  const invest = priceCutoffLot(days, () => 0, protocol);
  const result = compareCutoffVariants([{ candidate: waitOne, parent: invest }, { candidate: invest, parent: invest }]);
  assert.equal(result.lots, 2);
  assert.equal(result.timelyWaits, 1);
  assert.equal(result.timelyVsEarliestPoints, 6.25);
  assert.equal(result.timelyVsDirectionPoints, 6.25);
  assert.equal(result.worstRevertOneTimelyToDirectionPoints, 0);
  assert.equal(result.worstCancelOneTimelyWaitVsEarliestPoints, 0);
  assert.equal(compareCutoffVariants([]).timelyVsEarliestPoints, null);
});
