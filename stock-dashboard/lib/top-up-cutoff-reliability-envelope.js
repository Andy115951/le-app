const MISS = [0, 0.1, 0.25, 0.5, 0.75, 1];
const CANCEL = [0, 0.25, 0.5, 1];
const EPS = 1e-9;

function cancellationBudget(rows, before) {
  if (before <= EPS) return { status: "no_positive_edge_without_cancellation", probability: null };
  let retained = before, extent = 0;
  for (const { probability, loss } of rows) {
    if (loss <= 0) break;
    const possible = probability * loss;
    if (retained <= possible) return { status: "finite", probability: extent + retained / loss };
    retained -= possible;
    extent += probability;
  }
  return { status: "not_reached_at_one_cancellation_per_path", probability: null };
}

function summarizeCutoffReliability(paths, months) {
  if (!Number.isInteger(months) || months < 1 || months > 12 || paths.length !== 2 ** months) {
    throw new Error("Reliability requires all mixed cutoff paths");
  }
  const ids = new Set(paths.map(({ mask }) => mask));
  if (ids.size !== paths.length || paths.some(({ mask }) => !Number.isInteger(mask) || mask < 0 || mask >= paths.length)) {
    throw new Error("Each exact mixed cutoff path must occur once");
  }
  if (paths.some(({ baseline, before, randomCancel, worstCancel }) =>
    ![baseline, before, randomCancel, worstCancel].every(Number.isFinite) || baseline <= 0)) {
    return { status: "unmatched_full_path_coverage" };
  }
  if (paths.some(({ before, randomCancel, worstCancel }) => worstCancel > Math.min(before, randomCancel) + EPS)) {
    throw new Error("A worst-case cancellation cannot beat the unchanged or uniformly restored path payoff");
  }
  const rows = paths.map((row) => ({ ...row, missed: row.mask.toString(2).replace(/0/g, "").length,
    loss: row.baseline * Math.max(0, row.before - row.worstCancel) }));
  const arbitraryPayoff = Math.min(...rows.map(({ baseline, worstCancel }) => baseline * worstCancel));
  const aggregate = (weighted) => {
    const denominator = weighted.reduce((sum, row) => sum + row.probability * row.baseline, 0);
    const before = weighted.reduce((sum, row) => sum + row.probability * row.baseline * row.before, 0);
    const random = weighted.reduce((sum, row) => sum + row.probability * row.baseline * row.randomCancel, 0);
    const worst = weighted.reduce((sum, row) => sum + row.probability * row.baseline * row.worstCancel, 0);
    return { denominator, before, random, worst };
  };
  const byMissProbability = Object.fromEntries(MISS.map((p) => {
    const weighted = rows.map((row) => ({ ...row, probability: p ** row.missed * (1 - p) ** (months - row.missed) }))
      .filter(({ probability }) => probability > 0).sort((a, b) => b.loss - a.loss);
    const { before, denominator, random, worst } = aggregate(weighted);
    const targetedCost = (budget) => {
      let remaining = budget, total = 0;
      for (const { probability, loss } of weighted) {
        const used = Math.min(probability, remaining);
        total += used * loss;
        remaining -= used;
        if (remaining <= 0) break;
      }
      return total;
    };
    // Both distributions use positive benchmark units, so compare the expected excess units directly.
    const arbitraryCutoffPathMixBreakEven = worst <= EPS ? 0 : arbitraryPayoff < 0 ? worst / (worst - arbitraryPayoff) : null;
    return [p, { breakEvenTargetedCancellation: cancellationBudget(weighted, before), arbitraryCutoffPathMixBreakEven,
      expectedEdgePercent:
      Object.fromEntries(CANCEL.map((q) => [q, { randomOverRequestedWaits: ((1 - q) * before + q * random) / denominator,
        worstWaitIndependentOccurrence: ((1 - q) * before + q * worst) / denominator,
        targetedOccurrenceAndWait: (before - targetedCost(q)) / denominator }])) }];
  }));
  const conditional = Array.from({ length: months + 1 }, (_, misses) => {
    const group = rows.filter((row) => row.missed === misses).map((row) => ({ ...row, probability: 1 }));
    const { denominator, worst } = aggregate(group);
    return worst / denominator;
  });
  return { status: "matched_hypothetical_probabilities", byMissProbability,
    minimumExpectedEdgeIfAlwaysWorstCancelAcrossMissCounts: Math.min(...conditional) };
}

module.exports = { summarizeCutoffReliability };
