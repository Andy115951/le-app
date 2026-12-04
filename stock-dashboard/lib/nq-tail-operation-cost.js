const EPS = 1e-8;
const FEES_CENTS = [0, 10, 50, 100];

function scoreVisitSensitivity(edgePercent, visit) {
  const replay = (rate) => FEES_CENTS.map((costCents) => ({ costCents, edgePercent: edgePercent - costCents * rate }));
  return { ...visit, edgePercent,
    addedDateBreakEvenCents: edgePercent > EPS && visit.addedDatePointsPerCent > EPS ? edgePercent / visit.addedDatePointsPerCent : null,
    addedDateOnly: replay(visit.addedDatePointsPerCent),
    bothBooksPerDate: replay(visit.bothBooksPointsPerCent) };
}

function auditTailOperationCosts(variants, modelKeys) {
  const reports = Object.fromEntries(Object.entries(variants).map(([key, lanes]) => [key, Object.fromEntries(modelKeys.map((model) => {
    const rows = lanes.flatMap(({ models }) => models?.[model] ? [models[model]] : []);
    const active = rows.filter(({ added, removed, moved }) => added || removed || moved);
    const breakEven = active.flatMap(({ addedDateBreakEvenCents }) => addedDateBreakEvenCents !== null ? [addedDateBreakEvenCents] : []);
    const summarize = (basis) => FEES_CENTS.map((costCents, i) => {
      const edges = active.map((row) => row[basis][i].edgePercent);
      return { costCents, positive: edges.filter((edge) => edge > EPS).length,
        negative: edges.filter((edge) => edge < -EPS).length,
        rangePoints: edges.length ? [Math.min(...edges), Math.max(...edges)] : null };
    });
    return [model, { settledLanes: rows.length, unscoredLanes: lanes.length - rows.length, activeLanes: active.length,
      addedDatesWithNoDateRemoved: active.filter(({ added, removed }) => added && !removed).length,
      lanesWithNetAddedDates: active.filter(({ netVisits }) => netVisits > 0).length,
      addedDateBreakEvenRangeCents: breakEven.length ? [Math.min(...breakEven), Math.max(...breakEven)] : null,
      addedDateOnly: summarize("addedDateOnly"), bothBooksPerDate: summarize("bothBooksPerDate") }];
  }))]));
  return { scope: "modeled_final_tail_visit_cost_not_actual_fees_or_a_refit", shiftPremiumBps: 10, variants: reports };
}

module.exports = { scoreVisitSensitivity, auditTailOperationCosts };
