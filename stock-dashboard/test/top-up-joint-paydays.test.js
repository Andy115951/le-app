const test = require("node:test");
const assert = require("node:assert/strict");
const { summarizePaydays } = require("../lib/top-up-joint-paydays");

test("a payday wins only if both separate fund valuations are positive", () => {
  const scores = summarizePaydays([0.5, 0.3, 0.2, 0.1, -0.1, 0], [1, 2, 3]);
  assert.deepEqual(scores.winDaysBothFunds, [1]);
  assert.equal(scores.worstPercent, -0.1);
  assert.equal(scores.bestPercent, 0.5);
  assert.throws(() => summarizePaydays([1, 2, 3], [1, 2, 3]), /complete payday scores/);
});
