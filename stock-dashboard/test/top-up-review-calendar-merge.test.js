const assert = require("node:assert/strict");
const test = require("node:test");
const { reviewCalendarFlags, calendarMergeVeto } = require("../lib/top-up-review-calendar-merge");

const episode = "2040-01-01";
const market = (day, level, extras = {}) => ({ date: `2040-01-${day}`, level, episode, ...extras });
const days = (...dates) => dates.map((day) => ({ date: `2040-01-${day}` }));

test("only distinct closes in the same episode and dealing window count as a calendar merge", () => {
  const signals = [market("03", 15), market("04", 20)];
  const merged = reviewCalendarFlags(days("03", "07"), signals).get("2040-01-07");
  assert.deepEqual(merged, { episode, stage: 20, kind: "calendar_merge",
    lowerTrigger: "2040-01-03", trigger: "2040-01-04" });

  const separate = reviewCalendarFlags(days("03", "04", "07"), signals);
  assert.equal(separate.get("2040-01-04").stage, 15);
  assert.equal(separate.get("2040-01-07").kind, null);
  assert.equal(reviewCalendarFlags(days("03", "07"), [market("04", 20, { combined: true })])
    .get("2040-01-07").kind, "same_market_close");
  assert.equal(reviewCalendarFlags(days("03", "07"), [signals[0], market("04", 20, { episode: "2040-01-04" })])
    .get("2040-01-07").kind, null);
});

test("the veto replaces only a matching merged 20% review, without mutating locked weights", () => {
  const weights = [{ earliest: 0.5, wait3: 0.5 }, { wait3: 1 }];
  const row = { episode, stages: [20], entries: ["2040-01-07"] };
  const flags = reviewCalendarFlags(days("03", "07"), [market("03", 15), market("04", 20)]);
  assert.deepEqual(calendarMergeVeto(row, weights, flags).weights, [weights[0], { earliest: 1 }]);
  assert.deepEqual(weights[1], { wait3: 1 });
  assert.throws(() => calendarMergeVeto({ ...row, stages: [15] }, weights, flags), /does not match/);
  assert.throws(() => calendarMergeVeto(row, weights, new Map()), /does not match/);
  const sameClose = reviewCalendarFlags(days("03", "07"), [market("04", 20, { combined: true })]);
  assert.deepEqual(calendarMergeVeto(row, weights, sameClose).weights, weights);
});
