const test = require("node:test");
const assert = require("node:assert/strict");
const { MENU, fitStageRounds, stageLags } = require("../lib/top-up-review-stage-fit");

test("stage-specific waits can shorten at actual deeper access and do not spend the next lot in advance", () => {
  const policy = MENU.find(({ id }) => id === "dropLinked:5:3");
  const first = { level: 15, index: 2 }, later = { level: 20, index: 4 };
  assert.deepEqual(stageLags(policy, [first], [true]), [5]);
  assert.deepEqual(stageLags(policy, [first, later], [true, false]), [2, 0]);
  assert.deepEqual(stageLags(policy, [first, { ...later, index: 2 }], [true, true]), [0, 3]);
});

test("one volatile round can choose the timely-average winner but not pass the omission guard", () => {
  const cases = Array.from({ length: 4 }, (_, i) => ({ choices: Object.fromEntries(MENU.map(({ id }) => [
    id, id === "fixed:0:1" ? { timely: i === 0 ? 4 : -0.5, weakest: i === 0 ? 3 : -0.5 } : { timely: 0, weakest: 0 }
  ])) }));
  assert.equal(MENU.length, 106);
  assert.equal(fitStageRounds(cases, "timelyPercent").id, "fixed:0:1");
  assert.equal(fitStageRounds(cases, "weakestLeaveOneRoundOutPercent").id, "fixed:0:0");
  assert.equal(fitStageRounds(cases.slice(0, 3), "timelyPercent").status, "insufficient_settled_rounds");
});
