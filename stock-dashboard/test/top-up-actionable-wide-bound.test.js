const test = require("node:test");
const assert = require("node:assert/strict");
const { solveActiveOnly, buildWideBoundLanes } = require("../lib/top-up-actionable-wide-bound");

test("forcing active exposure retains a negative ceiling instead of padding it with earliest", () => {
  const lanes = [{ id: "a", edges: { earliest: 0, p: 1, q: -2 } }, { id: "b", edges: { earliest: 0, p: -1, q: 1 } }];
  const result = solveActiveOnly(lanes, "edges", ["p", "q"]);
  assert.ok(Math.abs(result.achievedPercent + 0.2) < 1e-10);
  assert.ok(Math.abs(result.upperPercent + 0.2) < 1e-10);
  assert.ok(Math.abs(result.weights.p - 0.6) < 1e-10);
  assert.equal(result.weights.earliest, undefined);
  assert.equal(solveActiveOnly(lanes, "edges", []), null);
});

test("expanded audit rejects missing histories or an incomplete experimental menu", () => {
  assert.throws(() => buildWideBoundLanes({ fits: [] }), /both identified/);
  const fits = ["2019-12-31", "2023-08-31"].map((through) => ({ training: { through } }));
  assert.throws(() => buildWideBoundLanes({ fits }), /same complete family/);
});
