const assert = require("node:assert/strict");
const { test } = require("node:test");
const { auditLotGrid } = require("../lib/top-up-review-stage-lot-grid");

const BASE = "fixed:0:0", ZERO = "fixed:0:0:0:0";
const grid = [{ id: "a", lot: 100, minimum: 1 }, { id: "b", lot: 200, minimum: 1 }];
const fixed = [{ id: ZERO }, { id: "delay" }];
const daily = [{ id: "earliest" }];
const rounds = (build) => Object.fromEntries(grid.map(({ id, lot }) => [id, build(id, lot)]));
const row = (episode, lot, delay) => ({
  status: "matched", episode, reviewIdentity: `15:${episode}`, mark: `${episode}-mark`, stages: [15],
  entries: [episode], fundedPrincipalCents: lot, laneBaselineUnits: [lot, lot],
  lanes: [{ [ZERO]: 0, delay }, { [ZERO]: 0, delay }], fillSignalPaths: [{ earliest: { edgePercent: 0 } }]
});
const run = (train, holdouts) => auditLotGrid(train, holdouts, fixed, daily, grid, ["delay"]);

test("lot-grid transfer preserves individual scenario payoffs, including settlement failures", () => {
  const training = rounds((id, lot) => [row("A", lot, id === "a" ? 2 : -2)]);
  const index = rounds((id, lot) => [row("B", lot, id === "a" ? 3 : null)]);
  const nav = rounds((id, lot) => [row("B", lot, id === "a" ? 2 : 5)]);
  const result = run(training, { index, nav });
  assert.equal(result.locked.delay.normal.bothPositive, 1);
  assert.equal(result.locked.delay.normal.incomplete, 1);
  assert.equal(result.locked.delay.oneRoundRestored.tie, 1);
  const { exactSize, acrossSizes } = result.fits.unguarded.shared;
  assert.equal(exactSize.fitted.a.pick.rule15, "delay");
  assert.equal(exactSize.fitted.b.pick.rule15, BASE);
  assert.equal(exactSize.normal.bothPositive, 1);
  assert.equal(acrossSizes.pick.rule15, BASE);
  assert.equal(acrossSizes.normal.tie, 2);
});

test("lot comparisons use the same qualifying rounds and refuse funding or date changes", () => {
  const training = rounds((id, lot) => [row("A", lot, 2)]);
  const later = rounds((id, lot) => [row("B", lot, 2), id === "a" ?
    row("C", lot, 2) : { ...row("C", lot, 2), status: "unmatched_principal" }]);
  const result = run(training, { index: later });
  assert.equal(result.matched.index.matchedRounds, 1);
  assert.deepEqual(result.matched.index.excluded.b, [{ episode: "C", unavailableIn: ["b"] }]);
  assert.throws(() => run(training, { index: { ...later, b: [{ ...later.b[0], mark: "different" }, later.b[1]] } }), /evaluation dates/);
  assert.throws(() => run(training, { index: { ...later, b: [{ ...later.b[0], fundedPrincipalCents: 10 }, later.b[1]] } }), /funded principal/);
  assert.throws(() => run(training, { index: { ...later, b: later.b.slice(0, 1) } }), /review set/);
});
