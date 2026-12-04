const assert = require("node:assert/strict");
const test = require("node:test");
const { payoffOverlapAudit } = require("../lib/top-up-payoff-overlap");

const make = (entries) => entries.map(([i, edge]) =>
  ({ i, edge, date: new Date(Date.UTC(2030, 0, 1 + i)).toISOString().slice(0, 10) }));

test("nonoverlap offsets preserve the original dealing index when pair coverage has gaps", () => {
  const audit = payoffOverlapAudit(make([[0, 8], [1, 1], [3, 4], [7, -5], [8, 0]]), 2);
  assert.equal(audit.widthDealingDays, 3);
  assert.deepEqual(audit.offsets, [{ offset: 0, lots: 2, meanEdgePoints: 6 },
    { offset: 1, lots: 2, meanEdgePoints: -2 }, { offset: 2, lots: 1, meanEdgePoints: 0 }]);
  assert.deepEqual(audit.offsetSigns, { positive: 1, negative: 1, tied: 1 });
  assert.deepEqual(audit.offsetRangePoints, [-2, 6]);
  assert.equal(audit.meanEdgePoints, 1.6);
});

test("worst withheld block checks all contiguous dealing-day starts without borrowing offsets", () => {
  const rows = make([[0, 5], [1, 5], [4, -5], [9, 6], [10, 7], [11, 6], [13, 0], [16, -8]]);
  for (const mark of [1, 2, 3, 5, 7, 12, 20]) {
    const brute = Array.from({ length: rows.at(-1).i + 1 }, (_, first) => {
      const kept = rows.filter(({ i }) => i < first || i > first + mark);
      return kept.length && kept.length < rows.length ? kept.reduce((sum, { edge }) => sum + edge, 0) / kept.length : Infinity;
    });
    assert.equal(payoffOverlapAudit(rows, mark).worstAfterDroppingBlock.remainingMeanEdgePoints, Math.min(...brute));
  }
  assert.deepEqual(payoffOverlapAudit(rows, 2).worstAfterDroppingBlock, {
    firstRemovedDate: "2030-01-10", lastRemovedDate: "2030-01-12", removedLots: 3,
    removedEdgePoints: 19, remainingMeanEdgePoints: -0.6
  });
});

test("empty and single-observation audits do not invent a withheld estimate", () => {
  const empty = payoffOverlapAudit([]);
  assert.equal(empty.meanEdgePoints, null);
  assert.equal(empty.offsetRangePoints, null);
  assert.deepEqual(empty.offsets, []);
  assert.equal(payoffOverlapAudit(make([[0, 1]])).worstAfterDroppingBlock, null);
  assert.throws(() => payoffOverlapAudit(make([[2, 0], [1, 0]])), /ordered unique/);
  assert.throws(() => payoffOverlapAudit(make([[2, NaN]])), /finite paired edges/);
});
