function worstCommonNavEdge(days, basisPoints) {
  if (!Number.isFinite(basisPoints) || basisPoints < 0 || basisPoints >= 10000) throw new Error("Use a bounded symmetric NAV band");
  const sorted = days.filter(({ earliestUnits, candidateUnits }) => earliestUnits || candidateUnits)
    .toSorted((a, b) => (a.earliestUnits ? a.candidateUnits / a.earliestUnits : Infinity) -
      (b.earliestUnits ? b.candidateUnits / b.earliestUnits : Infinity));
  const band = basisPoints / 10000, low = 1 / (1 + band), extra = 1 / (1 - band) - low;
  let base = sorted.reduce((sum, row) => sum + row.earliestUnits * low, 0);
  let trial = sorted.reduce((sum, row) => sum + row.candidateUnits * low, 0);
  if (!(base > 0) || !(trial > 0)) throw new Error("NAV stress needs matched positive units");
  // Lower NAV amplifies the lowest candidate-to-baseline unit ratios first.
  for (const row of sorted) {
    if (row.candidateUnits >= trial / base * row.earliestUnits) break;
    base += row.earliestUnits * extra;
    trial += row.candidateUnits * extra;
  }
  return 100 * (trial / base - 1);
}

function navBandBreakEvenBps(days) {
  let gain = 0, loss = 0;
  for (const { earliestUnits, candidateUnits } of days) {
    const delta = candidateUnits - earliestUnits;
    gain += Math.max(0, delta);
    loss += Math.max(0, -delta);
  }
  if (gain <= loss) return 0;
  if (!loss) return null;
  return 10000 * (gain - loss) / (gain + loss);
}

module.exports = { worstCommonNavEdge, navBandBreakEvenBps };
