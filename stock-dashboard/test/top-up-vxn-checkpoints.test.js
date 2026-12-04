const assert = require("node:assert/strict");
const test = require("node:test");
const { vxnCheckpointLags, vxnCalendarControls } = require("../lib/top-up-vxn-checkpoints");

const tables = (n) => Array.from({ length: n }, () => ({ down: { wait: true }, notDown: { wait: false } }));

test("VXN can shorten a parent wait but never makes it wait past a stop", () => {
  const a = vxnCheckpointLags(["down", "down", "notDown", "down", "down"], tables(5),
    [[91, 91], [89, 91], [99, 99], [0, 0], [99, 99]]);
  assert.deepEqual(a, { highOnlyLag1: 1, vetoHighLag1: 0, highOnlyLag0: 2, vetoHighLag0: 0 });
  assert.deepEqual(vxnCheckpointLags(Array(5).fill("down"), tables(5), Array(5).fill([90, 90])),
    { highOnlyLag1: 5, vetoHighLag1: 0, highOnlyLag0: 5, vetoHighLag0: 0 });
});

test("a missing close falls back only for that publication lag and never uses the other lag", () => {
  const b = vxnCheckpointLags(["down", "down", "down"], tables(3), [[91, null], [91, 10], [89, 91]]);
  assert.deepEqual(b, { highOnlyLag1: 2, vetoHighLag1: 0, highOnlyLag0: 1, vetoHighLag0: 2 });
  assert.throws(() => vxnCheckpointLags(["down"], tables(1), [undefined]), /dated VXN/);
});

test("rotations reuse the observed monthly lag counts instead of importing dates from other months", () => {
  const rows = [[0, 100, 1000], [0, 10, 25], [0, -500, -1250], [0, -250, -1000]].map((releaseEdges, i) => {
    const lag = [1, 0, 0, 2][i];
    return { releaseEdges, decisions: { test: lag }, edges: { test: releaseEdges[lag] } };
  });
  const months = new Map([["2030-01", rows.slice(0, 2)], ["2030-02", rows.slice(2)]]);
  const gate = vxnCalendarControls(rows, months, "test");
  assert.equal(gate.observed, -225);
  assert.deepEqual(gate.controls.filter(({ changed }) => changed).map(({ meanEdgePercent }) => meanEdgePercent), [-310, -310, -310]);
  assert.equal(gate.beatsAllChangedControls, true);
});
