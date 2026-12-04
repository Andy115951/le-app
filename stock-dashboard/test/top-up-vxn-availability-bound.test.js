const assert = require("node:assert/strict");
const test = require("node:test");
const { mixedAvailabilityBound } = require("../lib/top-up-vxn-availability-bound");
const { vxnLagPayoffs } = require("../lib/top-up-vxn-checkpoints");

test("overlapping lots cannot choose different data availability on the same date", () => {
  const windows = [{ index: 0, payoffs: [0, 5, 0, 5] }, { index: 1, payoffs: [7, 7, 0, 0] }];
  const x = mixedAvailabilityBound(windows, 2);
  assert.deepEqual([x.lowerEdgePercent, x.upperEdgePercent], [2.5, 3.5]);
  assert.deepEqual([x.allLag1, x.allLag0], [3.5, 2.5]);
  assert.equal(x.potentiallyAffectedLots, 2);
});

test("the calendar-state bound matches enumeration with gaps and varying start offsets", () => {
  for (let k = 1; k <= 5; k++) {
    const windows = [2, 4, 5, 8].map((index) => ({ index,
      payoffs: Array.from({ length: 2 ** k }, (_, i) => ((i * i + i * index) % 23) - 11) }));
    const options = Array.from({ length: 2 ** (9 + k) }, (_, mask) => windows.reduce((edge, { index, payoffs }) =>
      edge + payoffs[(mask >> (9 - index)) & (2 ** k - 1)] / windows.length, 0));
    const range = mixedAvailabilityBound(windows, k);
    assert.deepEqual([range.lowerEdgePercent, range.upperEdgePercent], [Math.min(...options), Math.max(...options)]);
  }
  assert.equal(mixedAvailabilityBound([], 5), null);
  assert.throws(() => mixedAvailabilityBound([{ index: 0, payoffs: [0, null] }], 1), /fully priced/);
});

test("mixed masks price both fixed lag extremes and only known checkpoints", () => {
  const path = ["down", "down", "down"];
  const parents = path.map(() => ({ down: { wait: true } }));
  const ranks = [[91, 87], [91, null], [88, 95]];
  const p = vxnLagPayoffs(path, parents, ranks, [0, -1, 2, 5]);
  assert.equal(p.highOnly[0], 2);
  assert.equal(p.highOnly[7], 0);
  assert.equal(p.highOnly[1], 5);
  assert.equal(p.vetoHigh[0], 0);
  assert.equal(p.vetoHigh[7], 2);
  assert.equal(p.vetoHigh[6], 5);
});
