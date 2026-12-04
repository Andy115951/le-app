const test = require("node:test");
const assert = require("node:assert/strict");
const { cutoffJointBounds } = require("../lib/qdii-funded-depth-cutoff");

const lot = (nominal, episode, onTime, late) => ({ nominal, episode, onTime: { 2: onTime }, late: { 2: late } });

test("Two valuations can fail separately after one miss but require two common misses to fail together", () => {
  const a = "2030-01-28", b = "2030-03-28";
  const out = cutoffJointBounds({ x: [lot(a, "a", 1, -3), lot(b, "b", 1, 1)],
    y: [lot(a, "a", 1, 1), lot(b, "b", 1, -3)] }, 2);
  assert.equal(out.paths, 4);
  assert.equal(out.firstMissCountWithAnyLossOrTie, 1);
  assert.equal(out.firstMissCountWithAllLossOrTie, 2);
  assert.equal(out.byMissCount[1].allValuationsNonpositive, 0);
  assert.deepEqual(out.byMissCount[2].worstJoint, { edgePercent: -1, missed: [a, b], edgesByValuation: { x: -1, y: -1 } });
});

test("Shared receipt matching rejects a different round and gives the remaining rounds equal weight", () => {
  const a = lot("2030-01-28", "a", 5, 1), b = lot("2030-02-28", "a", 5, 1), c = lot("2031-01-28", "b", -1, -1);
  const mismatch = lot("2032-01-28", "other", 25, 25);
  const out = cutoffJointBounds({ x: [a, b, c, mismatch], y: [a, b, c, { ...mismatch, episode: "different" }] }, 2);
  assert.equal(out.mismatchedRounds, 1);
  assert.equal(out.sharedLots, 3);
  assert.equal(out.distinctRounds, 2);
  assert.equal(out.byMissCount[0].worstJoint.edgePercent, 2);
  assert.equal(out.byMissCount[1].worstJoint.edgePercent, 1);
  assert.equal(out.byMissCount[2].worstJoint.edgePercent, 0);
});

test("No common lots or over-limit enumeration cannot produce a failure threshold", () => {
  assert.equal(cutoffJointBounds({ x: [], y: [] }, 2).status, "no_common_funded_windows");
  const dates = Array.from({ length: 21 }, (_, i) => lot(String(i), "a", 1, 0));
  const out = cutoffJointBounds({ x: dates, y: dates }, 2);
  assert.equal(out.status, "enumeration_limit");
  assert.equal(out.firstMissCountWithAnyLossOrTie, undefined);
});
