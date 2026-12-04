const test = require("node:test");
const assert = require("node:assert/strict");
const { scoreWaitExchanges, summarizeWaitExchanges } = require("../lib/top-up-month-end-wait-exchange");
const { priceSparseFriction } = require("../lib/top-up-day28-sparse-consensus");

const protocol = { reservePercent: 50, purchaseFeeBps: 20 };
const lot = 10000;
function plan(navs, starts, caps = {}) {
  return navs.map((nav, i) => ({ i, date: `2026-01-0${i + 1}`, headroom: caps[i] ?? lot,
    nav, deposit: starts.includes(i) }));
}
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} vs ${expected}`);

test("Exchange waits without changing capital, durations, or fees", () => {
  const rows = plan([100, 120, 100, 100, 80, 100], [0, 3]);
  const result = scoreWaitExchanges(rows, lot, protocol, [0, 1]);
  close(result.actualPercent, priceSparseFriction(rows, lot, protocol, [0, 1]).netAt10BpsPercent);
  close(result.groups.all.mean, priceSparseFriction(rows, lot, protocol, [1, 0]).netAt10BpsPercent);
  assert.equal(result.requested, 1);
  assert.equal(result.groups.moveWait.equalCashDays, 1);
  assert.equal(result.groups.swapDurations.matched, 0);
  assert.ok(result.actualPercent > 0 && result.groups.all.mean < 0);
});

test("Equal planned lags need not match actual cash delay with a binding quota", () => {
  const rows = plan([100, 120, 100, 100, 80, 100], [0, 3], { 0: lot / 2 });
  const result = scoreWaitExchanges(rows, lot, protocol, [1, 0]);
  close(result.actualPercent, 0);
  assert.equal(result.groups.all.matched, 1);
  assert.equal(result.groups.all.equalCashDays, 0);
  assert.equal(result.groups.all.equalCashDaysMean, null);
});

test("A finite comparison separates relocating a wait from exchanging positive lengths", () => {
  const rows = plan([10, 11, 13, 10, 12, 9, 10, 11, 12], [0, 3, 6]);
  const result = scoreWaitExchanges(rows, lot, protocol, [1, 2, 0]);
  assert.equal(result.requested, 3);
  assert.equal(result.groups.moveWait.matched, 2);
  assert.equal(result.groups.swapDurations.matched, 1);
  assert.equal(result.groups.all.equalCashDays, 3);
  assert.equal(scoreWaitExchanges(rows, lot, protocol, [0, 0, 0]).requested, 0);
});

test("Do not report a weighted comparison if a requested exchange cannot settle", () => {
  const matched = scoreWaitExchanges(plan([10, 11, 12, 13, 14], [0, 2]), lot, protocol, [1, 0]);
  const incomplete = scoreWaitExchanges(plan([10, 11, 12, 13, 14], [0, 4]), lot, protocol, [1, 0]);
  const results = [{ mask: 0, ...matched }, { mask: 1, ...incomplete }];
  assert.equal(incomplete.unpriced, 1);
  const summary = summarizeWaitExchanges(results, 1);
  assert.equal(summary.families.all.comparablePaths, 1);
  assert.equal(summary.families.all.conditionalSignalMinusBlindMeanPoints, null);
  assert.throws(() => summarizeWaitExchanges(results.slice(0, 1), 1), /every exact initial access path/);
});
