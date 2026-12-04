const assert = require("node:assert/strict");
const test = require("node:test");
const { selectionSignReference, frozenSignReference } = require("../lib/top-up-round-sign-reference");

test("Reselecting among correlated rules counts more patterns than looking only at the winner", () => {
  const rules = { fixed0: [0, 0, 0], long: [1, 1, 1], opposite: [-1, -1, -1] };
  const full = selectionSignReference(rules);
  assert.deepEqual(full, { candidates: 3, selectedRule: "long", observedEdgePercent: 1,
    patterns: 8, familyTail: 2, winnerOnlyTail: 1 });
  assert.deepEqual(selectionSignReference({ ...rules, same: rules.long }), { ...full, candidates: 4 });
});

test("Frozen cross-valuation tail counts one sign per market round, not one per valuation", () => {
  const positive = [1, 1, 1];
  const both = frozenSignReference({ index: positive, proxy: positive });
  assert.deepEqual(both, { observedEdgePercent: 1, observedByValuation: { index: 1, proxy: 1 },
    patterns: 8, tail: 1, minimumTailFraction: 1 / 8 });
  const opposite = frozenSignReference({ index: positive, proxy: [-1, -1, -1] });
  assert.equal(opposite.observedEdgePercent, -1);
  assert.equal(opposite.tail, 8);
});

test("Zero ties are included; empty, unsupported and malformed vectors fail closed", () => {
  assert.equal(selectionSignReference({ fixed0: [0, 0], lag1: [0, 0] }).familyTail, 4);
  assert.equal(frozenSignReference({ index: [0, 0], fund: [0, 0] }).tail, 4);
  for (const bad of [{}, { a: [] }, { a: [0], b: [0, 0] }, { a: [NaN] }, { a: Array(2) }, { a: Array(17).fill(0) }]) {
    assert.equal(selectionSignReference(bad), null);
    assert.equal(frozenSignReference(bad), null);
  }
});
