const test = require("node:test");
const assert = require("node:assert/strict");
const { cashPositions, flatWeights, pairValues } = require("../lib/top-up-pullback-carry");

test("interest is based on principal already credited and actually left after each fill", () => {
  const plan = [{ deposit: false }, { deposit: true }, { deposit: false }, { deposit: false }];
  assert.deepEqual(cashPositions(plan, [0, 40, 20, 40], 100), [0, 60, 40, 0]);
  assert.throws(() => cashPositions(plan, [10, 40, 20, 30], 100), /uncredited/);
});

test("interest counts non-dealing dates and compounds retained interest through the common mark", () => {
  const dates = ["2030-01-04", "2030-01-07", "2030-01-08"];
  const actual = flatWeights(dates, 6);
  const expected = (1.06 ** (3 / 365) - 1) * 1.06 ** (1 / 365);
  assert.ok(Math.abs(actual[0] - expected) < 1e-12);
  assert.deepEqual(flatWeights(dates, 0), [0, 0]);
});

test("the benchmark also gets its waiting cash interest; mixed cash paths are not root-solved", () => {
  const dates = ["2030-01-01", "2031-01-01"];
  const row = pairValues(1000, 990, [200, 0], [1000, 0], dates, flatWeights(dates, 2));
  assert.equal(row.breakEven.status, "estimated");
  assert.equal(row.breakEven.annualPercent, 1.25);
  assert.ok(Math.abs(row.proxyYieldEdgePercent - (1010 / 1004 - 1) * 100) < 1e-10);
  const mixed = pairValues(1000, 990, [200, 0, 0], [0, 500, 0], ["2030-01-01", "2030-01-30", "2030-02-03"]);
  assert.equal(mixed.breakEven.status, "crossingCashPaths");
  assert.equal(mixed.breakEven.annualPercent, null);
  assert.equal(mixed.proxyYieldEdgePercent, null);
});
