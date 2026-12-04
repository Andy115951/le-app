const EPS = 1e-10;
const average = (sum, n) => n ? sum / n : null;

function payoffOverlapAudit(rows, mark = 22) {
  const width = mark + 1;
  if (!Number.isInteger(mark) || mark < 1 || rows.some(({ i, date, edge }, j) =>
    !Number.isInteger(i) || i < 0 || !Number.isFinite(edge) || typeof date !== "string" ||
    (j && (rows[j - 1].i >= i || rows[j - 1].date >= date)))) {
    throw new Error("Overlap audit needs ordered unique dealing days and finite paired edges");
  }

  const phases = new Map();
  let total = 0;
  for (const { i, edge } of rows) {
    const phase = i % width;
    const group = phases.get(phase) ?? { sum: 0, lots: 0 };
    group.sum += edge;
    group.lots++;
    total += edge;
    phases.set(phase, group);
  }
  const offsets = [...phases].sort(([a], [b]) => a - b).map(([offset, { sum, lots }]) =>
    ({ offset, lots, meanEdgePoints: sum / lots }));
  const values = offsets.map(({ meanEdgePoints }) => meanEdgePoints);
  const positive = values.filter((value) => value > EPS).length;
  const negative = values.filter((value) => value < -EPS).length;

  // An interval with mark + 1 dealing indices is inclusive of its first and last indices.
  // Check every distinct set of removed observations, including blocks starting in gaps.
  const starts = [...new Set(rows.flatMap(({ i }) => [Math.max(0, i - mark), i + 1]))].sort((a, b) => a - b);
  let left = 0, right = 0, sum = 0, worst = null;
  for (const start of starts) {
    while (right < rows.length && rows[right].i < start + width) sum += rows[right++].edge;
    while (left < right && rows[left].i < start) sum -= rows[left++].edge;
    const removedLots = right - left;
    if (!removedLots || removedLots === rows.length) continue;
    const remainingMeanEdgePoints = (total - sum) / (rows.length - removedLots);
    if (!worst || remainingMeanEdgePoints < worst.remainingMeanEdgePoints - EPS) {
      worst = { firstRemovedDate: rows[left].date, lastRemovedDate: rows[right - 1].date,
        removedLots, removedEdgePoints: sum, remainingMeanEdgePoints };
    }
  }
  return { scope: "overlap_sensitivity_not_independent_samples_or_confidence_intervals", widthDealingDays: width,
    lots: rows.length, meanEdgePoints: average(total, rows.length), offsets,
    offsetSigns: { positive, negative, tied: values.length - positive - negative },
    offsetRangePoints: values.length ? [Math.min(...values), Math.max(...values)] : null,
    worstAfterDroppingBlock: worst };
}

module.exports = { payoffOverlapAudit };
