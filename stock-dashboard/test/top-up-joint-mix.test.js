const assert = require("node:assert/strict");
const test = require("node:test");
const { blendedEdges, fitMaximinMix } = require("../lib/top-up-joint-mix");

test("a blend allocates one fixed budget across the same lanes", () => {
  const edges = { earliest: [0, 0], a: [2, -1], b: [-1, 2] };
  assert.deepEqual(blendedEdges(edges, [{ rule: "a", percent: 50 }, { rule: "b", percent: 50 }]), [0.5, 0.5]);
  const choice = fitMaximinMix(edges, Object.keys(edges));
  assert.equal(choice.pure.mix[0].rule, "earliest");
  assert.equal(choice.pairAllowed.weakestPercent, 0.5);
  assert.throws(() => blendedEdges(edges, [{ rule: "a", percent: 50 }]), /same entire contribution/);
  assert.throws(() => blendedEdges({ a: [2, -1], b: [-1] }, [{ rule: "a", percent: 50 }, { rule: "b", percent: 50 }]), /identical funded lanes/);
});

test("the continuous analysis detects a profitable intersection missed by quarter share allocations", () => {
  const edges = { earliest: [0, 0], a: [4, -1], b: [-2, 1] };
  const choice = fitMaximinMix(edges, Object.keys(edges));
  assert.equal(choice.pairAllowed.weakestPercent, 0);
  assert.equal(choice.continuousPairCeiling.weakestPercent, 0.25);
  assert.deepEqual(choice.continuousPairCeiling.mix, [{ rule: "a", percent: 37.5 }, { rule: "b", percent: 62.5 }]);
});
