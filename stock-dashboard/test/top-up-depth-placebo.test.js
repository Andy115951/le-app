const assert = require("node:assert/strict");
const test = require("node:test");
const { depthTimingPlacebo, matchingArrangements } = require("../lib/top-up-depth-placebo");
const { releaseMatrix } = require("../lib/top-up-normalized-one-day-ceiling");

test("same-cash permutations exclude delayed fills and do not count repeated lags twice", () => {
  const lots = [
    { cash: [0, 3], values: [10, 12] },
    { cash: [0, 3], values: [20, 25] },
    { cash: [0, 3], values: [30, 28] },
    { cash: [0, 4], values: [40, 60] }
  ];
  const { count, mean, min, max } = matchingArrangements(lots, [1, 1, 0, 0]);
  assert.deepEqual({ count, min, max }, { count: 3n, min: 100, max: 107 });
  assert.ok(Math.abs(mean - (107 + 100 + 103) / 3) < 1e-10);
});

test("placebo holds the funding year, parent lag and principal fixed and excludes the observed arrangement from its mean", () => {
  const protocol = { budgetCents: 400, reservePercent: 50, purchaseFeeBps: 0 };
  const build = (cap) => [2030, 2030, 2030, 2031].flatMap((year, n) =>
    Array.from({ length: 3 }, (_, j) => ({
      i: n * 3 + j, date: new Date(Date.UTC(year, n, j + 1)).toISOString().slice(0, 10),
      deposit: !j, nav: j === 1 ? [5, 20, 3, 4][n] : 10,
      headroom: n === 1 && j === 1 ? cap : 400
    })));
  const compare = (cap) => {
    const plan = build(cap);
    const matrix = releaseMatrix(plan, Array(4).fill(null), protocol, 1);
    const fields = { plan, lots: matrix.lots, baseline: [0, 0, 1, 0], protocol };
    return { fields, matrix, result: depthTimingPlacebo({ ...fields, augmented: [1, 0, 0, 0] }) };
  };
  const { result, matrix, fields } = compare(400);
  const observed = matrix.score([1, 0, 0, 0]).edgeVsEarliestPercent;
  const alternative = matrix.score([0, 1, 0, 0]).edgeVsEarliestPercent;
  assert.equal(result.status, "priced");
  assert.equal(result.matchingAlternatives, "1");
  assert.equal(result.cashWeightedDealingDays, 0.125);
  assert.ok(Math.abs(result.placeboMeanEdgeVsEarliestPercent - alternative) < 1e-8);
  assert.ok(Math.abs(result.observedMinusPlaceboMeanPoints - (observed - alternative)) < 1e-8);
  assert.equal(compare(0).result.status, "no_distinct_matched_calendar");
  assert.equal(depthTimingPlacebo({ ...fields, augmented: fields.baseline }).status, "no_changed_releases");
});
