const test = require("node:test");
const assert = require("node:assert/strict");
const { queuedReleaseByWaitCount } = require("../lib/top-up-queue-release-frontier");
const { fillTrace } = require("../lib/top-up-burst-study");
const { summarizeWaitBudget } = require("../lib/top-up-day28-wait-budget");

test("sparse 22-day min and max match enumerated choices even when the queue overlaps", () => {
  const protocol = { reservePercent: 50, purchaseFeeBps: 0 }, lot = 500;
  const plan = Array.from({ length: 36 }, (_, i) => ({
    i, nav: i === 27 ? 0.9 : i === 22 ? 1.4 : 1 + i / 100,
    headroom: i % 3 === 0 ? 90 : 200, minOrderCents: 100, deposit: i === 0 || i === 5
  }));
  const options = [[0, 5, 22], [0, 5, 22]];
  const combinations = options[0].flatMap((a) => options[1].map((b) => {
    const lags = [a, b];
    return { waits: lags.filter(Boolean).length, ...fillTrace(plan, lot, protocol, lags) };
  })).filter(({ invested }) => invested === 2 * lot);
  const expected = Array.from({ length: 3 }, (_, waits) => {
    const values = combinations.filter((row) => row.waits === waits).map(({ markedFundCents }) => markedFundCents);
    return { waits, lowerTerminalCents: Math.min(...values), upperTerminalCents: Math.max(...values) };
  });
  const report = queuedReleaseByWaitCount(plan, lot, protocol, options, undefined, 22);
  assert.equal(report.status, "priced");
  assert.deepEqual(report.byWaitCount, expected);
});

test("an at-most budget retains earliest and smaller wait sets even when exact best is not monotone", () => {
  const result = { status: "priced", maxStatesSeen: 12, byWaitCount: [
    { waits: 0, lowerTerminalCents: 0, upperTerminalCents: 0 },
    { waits: 1, lowerTerminalCents: -0.4, upperTerminalCents: 0.6 },
    { waits: 2, lowerTerminalCents: -1, upperTerminalCents: 0.1 }
  ] };
  const output = summarizeWaitBudget(result, (value) => value, 0.6, 2, 0.05);
  assert.deepEqual(output.atMost[2], { worstPercent: -1, bestPercent: 0.6 });
  assert.equal(output.minimumWaitsForBps[50], 1);
  assert.equal(output.minimumWaitsForBps[100], null);
  assert.throws(() => summarizeWaitBudget(result, (value) => value, 0.5, 2), /reconcile/);
  assert.throws(() => summarizeWaitBudget(result, (value) => value, 0.6, 2, 0.11), /exact wait-count/);
});
