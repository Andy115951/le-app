const assert = require("node:assert/strict");
const test = require("node:test");
const { isolateBothLags, exactQuarterlyBound } = require("../lib/top-up-relative-volatility-bound");
const { replaySouthernSharedQueue } = require("../lib/qdii-southern-shared-queue");

const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
const budgetCents = 1000;
const fixture = () => ["2030-01-04", "2030-01-07", "2030-02-04", "2030-02-05", "2030-03-04", "2030-03-05"]
  .map((date, index) => ({ date, index, headroom: 2000, minOrderCents: 100, nav: [1, 2, 1, 0.5, 1, 1][index] }));

test("separable quarterly min, mean and max reconcile to an exhaustive shared-queue replay", () => {
  const rows = fixture(), deposits = [rows[0], rows[2], rows[4]];
  const args = { rows, deposits, end: 5, budgetCents, protocol };
  const separated = isolateBothLags(args);
  assert.equal(separated.status, "separable");
  const paths = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const run = replaySouthernSharedQueue({ ...args, policies: ["earliest", "p0", "p1", "p2"],
    resolveLag: (key, i) => key === "earliest" ? 0 : paths[Number(key[1])][i] });
  const values = paths.map((_, i) => run.policies["p" + i].queuedEdgePercent);
  const priced = exactQuarterlyBound(separated, [true, true, true], paths[0],
    run.policies.earliest.queuedValueCents, run.policies.p0.queuedValueCents);
  assert.equal(priced.countMatchedSchedules, "3");
  assert.ok(Math.abs(priced.lowerPercent - Math.min(...values)) < 1e-8);
  assert.ok(Math.abs(priced.upperPercent - Math.max(...values)) < 1e-8);
  assert.ok(Math.abs(priced.expectedUniformPercent - values.reduce((a, b) => a + b, 0) / 3) < 1e-8);
  assert.ok(Math.abs(priced.observedPercent - values[0]) < 1e-8);
  assert.equal(priced.upperWithAnyFrequencyPercent, priced.upperPercent);
  assert.throws(() => exactQuarterlyBound(separated, [false, true, true], paths[0], 3000, 2750), /covered original/);
});

test("the exact bound refuses to break up lots that can compete for the next arrival's quota", () => {
  const rows = fixture(), deposits = [rows[0], rows[2], rows[4]];
  rows[0].headroom = rows[1].headroom = 400;
  const result = isolateBothLags({ rows, deposits, end: 5, budgetCents, protocol });
  assert.deepEqual(result, { status: "cannot_separate_overlapping_lots", firstUnprovenArrival: rows[0].date });
  assert.deepEqual(exactQuarterlyBound(result), result);
});
