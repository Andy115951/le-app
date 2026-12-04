const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTimingSelection, chooseTimingPolicy } = require("../lib/top-up-timing-selection");

const lot = (edges) => ({ edges: { fixed5: -1, fixed22: -1, dip3: -1, dual3: -1, ...edges }, equalDeployment: true });
const date = (year, month) => `${year}-${String(month).padStart(2, "0")}-01`;
const windows = Array.from({ length: 15 * 12 }, (_, i) => {
  const year = 2030 + Math.floor(i / 12);
  const month = i % 12 + 1;
  return { ...lot({ fixed5: 0.1, dip3: year < 2035 ? 1 : -0.3 }), from: date(year, month),
    mark: month === 12 ? date(year + 1, 1) : `${date(year, month).slice(0, 7)}-22` };
});
const markBlock = (rows) => ({ equalDeployment: true, mark: rows.at(-1).mark,
  fixed5: 0.2, fixed22: 0.5, dip3: -1.5, dual3: 0.8 });
const input = { from: "2030-01-01", through: "2044-12-31", windows, markBlock };

test("a lucky training half cannot override earliest, and signal arms must beat their fixed timer", () => {
  const unstable = chooseTimingPolicy([lot({ dual3: 3 })], [lot({ dual3: -0.1 })]);
  assert.equal(unstable.forced, "dual3");
  assert.equal(unstable.pooled, "dual3");
  assert.equal(unstable.guarded, "earliest");
  assert.equal(chooseTimingPolicy([lot({})], [lot({})]).pooled, "earliest");
  const first = lot({ dual3: 2, fixed22: 0.1 });
  const second = lot({ dual3: 0.1, fixed22: 0.2 });
  assert.equal(chooseTimingPolicy([first], [second]).guarded, "fixed22");
  assert.equal(chooseTimingPolicy([first], [first]).guarded, "dual3");
});

test("walk-forward excludes boundary-crossing marks and cannot choose from holdout results", () => {
  const [phase] = buildTimingSelection(input).phases;
  const [fold] = phase.folds;
  assert.equal(phase.testedBlocks, 1);
  assert.equal(fold.year, 2040);
  assert.deepEqual(fold.trainLotsByHalf, [59, 59]);
  assert.equal(fold.testLots, 35);
  assert.equal(fold.lastMark, "2042-11-22");
  assert.equal(fold.forced, "dip3");
  assert.equal(fold.guarded, "fixed5");
  assert.equal(phase.meanForcedEdgePercent, -1.5);
  assert.equal(phase.meanGuardedEdgePercent, 0.2);
  const future = windows.map((row) => row.mark < "2040-01-01" ? row : { ...row, edges: lot({ dual3: 99 }).edges });
  const changed = buildTimingSelection({ ...input, windows: future,
    markBlock: (rows) => ({ ...markBlock(rows), fixed5: -0.2, dip3: 3 }) }).phases[0].folds[0];
  assert.deepEqual(changed.scores, fold.scores);
  assert.equal(changed.forced, fold.forced);
  assert.equal(changed.guarded, fold.guarded);
  assert.equal(changed.guardedEdgePercent, -0.2);
});

test("missing months, unequal deployment, and incomplete history cannot produce a score", () => {
  for (const invalid of [
    { windows: windows.filter((row) => row.from !== "2032-05-01") },
    { markBlock: () => ({ equalDeployment: false }) },
    { through: "2042-12-30" }
  ]) {
    const study = buildTimingSelection({ ...input, ...invalid });
    assert.equal(study.status, "insufficient_complete_comparable_history");
    assert.equal(study.phases[0].meanGuardedEdgePercent, null);
  }
});
