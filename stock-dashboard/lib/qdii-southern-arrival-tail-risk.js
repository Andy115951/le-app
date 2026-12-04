const EPS = 1e-8, TAIL_SHARE = 0.1;
const mean = (xs) => xs.length ? xs.reduce((sum, x) => sum + x, 0) / xs.length : null;

function summarizeSouthernTail(scored, policies, lossKey) {
  const loss = (row, key) => row.outcomes[key].risk[lossKey];
  const ranked = [...scored].sort((a, b) => loss(b, "earliest") - loss(a, "earliest") || a.day.date.localeCompare(b.day.date));
  const tail = ranked.slice(0, Math.ceil(ranked.length * TAIL_SHARE));
  const outside = ranked.slice(tail.length);
  const months = [...new Set(tail.map(({ day }) => day.date.slice(0, 7)))];
  const compare = (key, cohort) => {
    const deltas = cohort.map((row) => {
      const { earliest, [key]: candidate } = row.outcomes;
      return { month: row.day.date.slice(0, 7), improvement: loss(row, "earliest") - loss(row, key),
        terminalEdge: (candidate.valueCents / earliest.valueCents - 1) * 100 };
    });
    const withoutMonth = months.map((month) => mean(deltas.filter((x) => x.month !== month).map((x) => x.improvement)))
      .filter(Number.isFinite);
    return { meanLossReductionPoints: mean(deltas.map((x) => x.improvement)),
      meanTerminalEdgePercent: mean(deltas.map((x) => x.terminalEdge)),
      outsideBaselineTailMeanTerminalEdgePercent: mean(outside.map(({ outcomes }) =>
        (outcomes[key].valueCents / outcomes.earliest.valueCents - 1) * 100)),
      requestedWaitInTail: cohort.filter(({ outcomes }) => outcomes[key].lag > 0).length,
      changedFillsInTail: cohort.filter(({ outcomes }) => outcomes[key].trace.some((amount, i) => amount !== outcomes.earliest.trace[i])).length,
      winsBoth: deltas.filter((x) => x.improvement > EPS && x.terminalEdge > EPS).length,
      lowerLossLowerTerminal: deltas.filter((x) => x.improvement > EPS && x.terminalEdge < -EPS).length,
      worstOmitArrivalMonthLossReductionPoints: withoutMonth.length ? Math.min(...withoutMonth) : null };
  };
  const openOnlyLoss = tail.map(({ outcomes }) => outcomes.earliest.openOnlyRisk[lossKey]);
  const clipped = scored.map(({ outcomes }) => outcomes.earliest.risk[lossKey] - outcomes.earliest.openOnlyRisk[lossKey]);
  if (clipped.some((value) => value < -EPS)) throw new Error("Open-only risk cannot exceed risk from all published NAV marks");
  return { pairedArrivals: scored.length, tailArrivals: tail.length, distinctTailArrivalMonths: months.length,
    meanEarliestTailLossPercent: mean(tail.map((row) => loss(row, "earliest"))),
    meanEarliestLossOnSameTailOpenOnlyPercent: mean(openOnlyLoss),
    extraLossRevealedArrivals: clipped.filter((value) => value > EPS).length,
    maxExtraLossRevealedPoints: clipped.length ? Math.max(...clipped) : null,
    policies: Object.fromEntries(policies.filter((key) => key !== "earliest").map((key) => [key, compare(key, tail)])) };
}

function buildSouthernArrivalTailRisk(scored, policies) {
  const horizons = (rows) => Object.fromEntries(["earlyLossPercent", "principalLossPercent"].map((key) =>
    [key, summarizeSouthernTail(rows, policies, key)]));
  return { scope: "paired_baseline_tail_selected_after_the_fact_not_portfolio_drawdown", tailShare: TAIL_SHARE,
    earlyThroughDealingDay: 5, ...horizons(scored), byArrivalYear: Object.fromEntries([...new Set(scored.map(({ day }) => day.date.slice(0, 4)))]
      .map((year) => [year, horizons(scored.filter(({ day }) => day.date.startsWith(year)))])) };
}

module.exports = { buildSouthernArrivalTailRisk };
