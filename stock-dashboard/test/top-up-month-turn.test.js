const test = require("node:test");
const assert = require("node:assert/strict");
const { expectedTurnAfter, actualIndexTurn, scoreLane } = require("../lib/top-up-month-turn");

test("the actionable approximation uses the next ordinary weekday, including across months and leap years", () => {
  assert.equal(expectedTurnAfter("2024-02-23"), false);
  assert.equal(expectedTurnAfter("2024-02-26"), true);
  assert.equal(expectedTurnAfter("2024-05-31"), true);
  assert.equal(expectedTurnAfter("2024-07-05"), false);
});

test("the index diagnostic counts a last session and the first three sessions, not calendar dates", () => {
  const market = ["2024-01-31", "2024-02-01", "2024-02-02", "2024-02-05", "2024-02-06", "2024-02-07"]
    .map((date, i) => ({ date, adjustedClose: 10 + i }));
  const result = actualIndexTurn(market, "2024-02-01", "2024-02-06");
  assert.equal(result.turn.sessions, 3);
  assert.equal(result.other.sessions, 1);
});

test("the full and split arms reconcile and the exact control can differ from scheduled labels", () => {
  const calendar = ["2024-01-03", "2024-01-04", "2024-02-14", "2024-02-15"].map((date) => ({ date }));
  const nav = [1, 2, 1, 0.5].map((nav) => ({ nav }));
  const rows = [nav, nav];
  const score = (rule, labels) => scoreLane(calendar, rows, [0, 2], rule, labels);
  assert.deepEqual(score("earliest").edgesPercent, [0, 0]);
  assert.deepEqual(score("fixed1").edgesPercent, [12.5, 12.5]);
  assert.deepEqual(score("waitOutsideTurn"), { waits: 1, calendarDays: 1,
    edgesPercent: [25, 25], versusMatchedWaitPoints: [18.75, 18.75] });
  assert.deepEqual(score("waitInsideTurn").edgesPercent, [-12.5, -12.5]);
  assert.deepEqual(score("waitOutsideExactTurn", [false, false, true]).edgesPercent, [-12.5, -12.5]);
});
