const assert = require("node:assert/strict");
const test = require("node:test");
const { fitJointVolatility } = require("../lib/top-up-joint-volatility");

const counts = [[8, 22, 8], [8, 22, 8], [8, 22, 8]];

function grade(side, lags) {
  const key = lags.join();
  const edge = key === "1,0,0" ? (side === 0 ? 2 : -1) : key === "3,0,0" ? 0.3 : key === "0,0,0" ? 0 : -1;
  return { counts, meanEdgePercent: edge, weakestPhase: edge };
}

test("joint fitting distinguishes a mean winner from a rule that beats earliest on both funds", () => {
  const result = fitJointVolatility([0, 1], grade);
  assert.deepEqual(result.mean.conditional.lags, [1, 0, 0]);
  assert.equal(result.mean.conditional.weakest, -1);
  assert.deepEqual(result.weakest.conditional.lags, [3, 0, 0]);
  assert.equal(result.weakest.conditional.weakest, 0.3);
});

test("unsupported states fall back to pooled lag and incompatible calendars are rejected", () => {
  const thin = [[5, 22, 8], [8, 22, 8], [8, 22, 8]];
  assert.deepEqual(fitJointVolatility([0, 1], (side, lags) => ({ ...grade(side, lags), counts: thin }))
    .mean.conditional.lags, [0, 0, 0]);
  assert.throws(() => fitJointVolatility([0, 1], (side, lags) => ({ ...grade(side, lags), counts: side ? thin : counts })),
    /same funded states/);
});
