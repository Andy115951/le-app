const test = require("node:test");
const assert = require("node:assert/strict");
const { informationFrontier } = require("../lib/top-up-information-frontier");

function paired(diffs) {
  const lots = diffs.map((d, i) => ({ values: [i + 100, i + 100 + d] }));
  const before = lots.reduce((sum, lot) => sum + lot.values[0], 0);
  return { lots, score: (lags) => ({ edgeVsEarliestPercent: (lots.reduce((sum, lot, i) =>
    sum + lot.values[lags[i]], 0) / before - 1) * 100 }) };
}

test("sorted bounds and error budgets match exhaustive choices with the same hit counts", () => {
  const diffs = [1, 4, 12, 23, -1, -5, -11, -19, 0];
  const matrix = paired(diffs);
  const exhaustive = Array.from({ length: 2 ** diffs.length }, (_, mask) => {
    const lags = diffs.map((_, i) => Number(Boolean(mask & (1 << i))));
    return { hits: diffs.filter((x, i) => x > 0 && lags[i]).length,
      falseWaits: diffs.filter((x, i) => x < 0 && lags[i]).length,
      bps: matrix.score(lags).edgeVsEarliestPercent * 100 };
  });
  const report = informationFrontier(matrix, 1);
  assert.deepEqual([report.beneficial, report.harmful, report.tied], [4, 4, 1]);
  for (const row of report.coverage) {
    const sample = exhaustive.filter((r) => r.hits === row.hits);
    const fixed = sample.filter((r) => r.falseWaits === row.falseWaitsForIllustration).map((r) => r.bps);
    [Math.min(...fixed), Math.max(...fixed)].forEach((value, i) => assert.ok(Math.abs(row.edgeAtIllustrativeFalseWaitsBps[i] - value) < 1e-8));
    for (const [target, limits] of Object.entries(row.falseWaitsAllowed)) {
      const max = (predicate) => [0, 1, 2, 3, 4].findLast((n) => predicate(sample.filter((r) => r.falseWaits === n))) ?? null;
      const qualifies = ({ bps }) => bps + 1e-8 >= Number(target);
      assert.equal(limits.underWorstPayoffAssignment, max((rows) => rows.every(qualifies)));
      assert.equal(limits.underBestPayoffAssignment, max((rows) => rows.some(qualifies)));
    }
  }
});

test("zero opportunity is not success for a positive hurdle, even with no false waits", () => {
  const noUpside = informationFrontier(paired([0, -5]), 1);
  assert.equal(noUpside.perfectEdgeBps, 0);
  assert.equal(noUpside.coverage[0].hits, 0);
  assert.equal(noUpside.coverage[0].falseWaitsAllowed[0].underBestPayoffAssignment, 0);
  assert.equal(noUpside.coverage[0].falseWaitsAllowed[10].underBestPayoffAssignment, null);
  assert.throws(() => informationFrontier(paired([-100]), 1), /positive/);
});

test("reject additive bounds that do not reconcile to a shared-capacity replay", () => {
  assert.throws(() => informationFrontier({ ...paired([1, -2, 3]), score: () => ({ edgeVsEarliestPercent: 123 }) }, 1), /reconcile/);
});
