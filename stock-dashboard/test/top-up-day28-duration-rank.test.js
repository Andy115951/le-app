const test = require("node:test");
const assert = require("node:assert/strict");
const { rankWaitDurations, uniqueSchedules } = require("../lib/top-up-day28-duration-rank");

test("exact enumeration preserves each group's lag multiset and never changes a zero-lag funding date", () => {
  const plans = [...uniqueSchedules([0, 5, 5, 10, 22], [[1, 2, 3], [4]])];
  assert.deepEqual(plans, [[0, 5, 5, 10, 22], [0, 5, 10, 5, 22], [0, 10, 5, 5, 22]]);
  assert.throws(() => [...uniqueSchedules([1, 2], [[0, 1]], 1)], /Too many/);
});

test("ranking distinguishes a useful allocation of the same wait lengths and a case with nothing to rank", () => {
  const plan = [1, 0.5, 2, 1, 2, 0.5].map((nav, i) => ({ i, nav, date: `2024-01-0${i + 1}`,
    minOrderCents: 100, headroom: Infinity, deposit: i === 0 || i === 3 }));
  const input = { plan, lot: 4000, protocol: { waitSessions: 22, reservePercent: 50, purchaseFeeBps: 0 } };
  const rank = rankWaitDurations({ ...input, lags: [1, 2] });
  assert.equal(rank.waited, 2);
  assert.equal(rank.allWaitedDates.schedules, 2);
  assert.equal(rank.allWaitedDates.beatObserved, 0);
  assert.equal(rank.allWaitedDates.tiedObserved, 1);
  assert.ok(rank.observedEdgePercent > rank.allWaitedDates.meanEdgePercent);
  assert.deepEqual(rank.withinYear, rank.allWaitedDates);
  const none = rankWaitDurations({ ...input, lags: [0, 0] });
  assert.equal(none.allWaitedDates.schedules, 1);
  assert.equal(none.allWaitedDates.meanEdgePercent, 0);
});
