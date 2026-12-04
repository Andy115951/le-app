const test = require("node:test");
const assert = require("node:assert/strict");
const { certifyActionableLanes, requireMatchedScenario, buildActionableBoundLanes } = require("../lib/top-up-actionable-family-bound");

test("the bound identifies complementarity when a mix really does beat earliest in both lanes", () => {
  const result = certifyActionableLanes([
    { id: "a", edges: { earliest: 0, left: 2, right: -1 } },
    { id: "b", edges: { earliest: 0, left: -1, right: 2 } }
  ], "edges");
  assert.ok(Math.abs(result.achievedPercent - 0.5) < 1e-10);
  assert.ok(Math.abs(result.upperPercent - 0.5) < 1e-10);
  assert.ok(Math.abs(result.weights.left - 0.5) < 1e-10);
  assert.ok(Math.abs(result.certificate.reduce((sum, row) => sum + row.weight, 0) - 1) < 1e-10);
});

test("without any universal tie a dual scenario mix can still certify earliest as the maximin result", () => {
  const lanes = [
    { id: "a", edges: { earliest: 0, left: 1, right: -2 } },
    { id: "b", edges: { earliest: 0, left: -2, right: 1 } }
  ];
  const result = certifyActionableLanes(lanes, "edges");
  assert.deepEqual(result.weights, { earliest: 1 });
  assert.equal(result.achievedPercent, 0);
  assert.ok(Math.abs(result.upperPercent) < 1e-10);
  for (const policy of ["left", "right"]) {
    assert.ok(result.certificate.reduce((sum, { id, weight }) =>
      sum + weight * lanes.find((row) => row.id === id).edges[policy], 0) <= 1e-10);
  }
});

test("reject incomplete studies and mismatched funding dates or marks instead of treating them as ties", () => {
  const reference = { months: ["2024-01", "2024-02"], mark: "2024-04-01" };
  assert.doesNotThrow(() => requireMatchedScenario(reference, { ...reference, months: [...reference.months] }));
  assert.throws(() => requireMatchedScenario(reference, { ...reference, mark: "2024-04-02" }), /common mark/);
  assert.throws(() => requireMatchedScenario(reference, { ...reference, months: ["2024-01", "2024-03"] }), /identical funding/);
  assert.throws(() => buildActionableBoundLanes({ fits: [] }), /Both prescribed/);
});
