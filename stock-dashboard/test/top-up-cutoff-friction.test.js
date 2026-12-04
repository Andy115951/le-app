const test = require("node:test");
const assert = require("node:assert/strict");
const { cutoffCostBasis, weakestCutoffFee, feeLimit } = require("../lib/top-up-cutoff-friction");
const { priceSparseFriction } = require("../lib/top-up-day28-sparse-consensus");

test("the worst fee and single-cancellation ratios match exhaustive patterns", () => {
  const lanes = [[[1, 5, 4], [2, 4, 1]], [[4, 1, 1], [3, -2, 1]], [[7, 3, 2], [9, 1, 6]]]
    .map((pair) => pair.map(([weight, grossPayoff, movedPayoff]) => ({ weight, grossPayoff, movedPayoff })));
  for (const bps of [0, 10, 25]) for (const cancelled of [null, 0, 1, 2]) {
    const edges = Array.from({ length: 8 }, (_, mask) => {
      const picked = lanes.map((pair, i) => pair[(mask >> i) & 1]);
      const weight = picked.reduce((sum, lane) => sum + lane.weight, 0);
      return picked.reduce((sum, x, i) => sum + (i === cancelled ? 0 :
        x.grossPayoff - x.movedPayoff * bps / (10000 + bps)), 0) / weight;
    });
    assert.ok(Math.abs(weakestCutoffFee(lanes, bps, cancelled).edgePercent - Math.min(...edges)) < 1e-10);
  }
});

test("fee limit finds a change in the weakest lane and handles no robust gross gain", () => {
  const lane = (grossPayoff, movedPayoff) => ({ weight: 1, grossPayoff, movedPayoff });
  const lanes = [[lane(1, 100), lane(2, 500)], [lane(1, 300), lane(1, 300)]];
  const breakpoint = 10000 * (3 / 800) / (1 - 3 / 800);
  assert.ok(Math.abs(feeLimit(lanes, false).bps - breakpoint) < 1e-7);
  const cancel = feeLimit(lanes, true);
  assert.ok(Math.abs(cancel.bps - (10000 / 299)) < 1e-7);
  assert.equal(feeLimit([[lane(-1, 1), lane(2, 3)]], false).status, "no_robust_gain_at_zero_fee");
});

test("10 bp cost basis reconciles after applying a common ordinary purchase fee", () => {
  const plan = [1, 1.001, 1.002].map((nav, i) => ({ date: `2024-01-0${i + 1}`, i, nav,
    headroom: 80000, minOrderCents: 100, deposit: i === 0 }));
  const lot = 80000, protocol = { reservePercent: 50, waitSessions: 22, purchaseFeeBps: 12 };
  const basis = cutoffCostBasis(plan, lot, protocol, [1]);
  const net = (basis.grossPayoff - basis.movedPayoff * 10 / 10010) / basis.weight;
  assert.ok(Math.abs(net - priceSparseFriction(plan, lot, protocol, [1], false).netAt10BpsPercent) < 1e-10);
});
