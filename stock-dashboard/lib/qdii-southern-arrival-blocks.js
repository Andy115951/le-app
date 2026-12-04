const EPS = 1e-8;
const OMIT_LENGTHS = [63, 126];

function summarize(rows, policyNames) {
  const means = rows.map(({ means }) => means);
  return {
    scenarios: rows.length,
    retainedArrivalsRange: rows.length ? [Math.min(...rows.map(({ count }) => count)), Math.max(...rows.map(({ count }) => count))] : null,
    policies: Object.fromEntries(policyNames.map((key, i) => {
      const edges = means.map((row) => row[i]);
      const min = edges.indexOf(Math.min(...edges)), max = edges.indexOf(Math.max(...edges));
      return [key, {
        meanEdgeRangePercent: edges.length ? [edges[min], edges[max]] : null,
        worstScenario: rows[min]?.key ?? null,
        bestScenario: rows[max]?.key ?? null,
        positiveScenarios: edges.filter((edge) => edge > EPS).length,
        negativeScenarios: edges.filter((edge) => edge < -EPS).length,
        bestOrTiedScenarios: means.filter((row) => row[i] >= Math.max(...row) - EPS).length
      }];
    }))
  };
}

function buildArrivalBlockAudit({ windows, dealingDates, markAfterSessions, policies }) {
  const stride = markAfterSessions + 1;
  const rows = windows.map(({ day, outcomes }) => ({
    start: day.index, end: day.index + markAfterSessions,
    edges: policies.map((key) => (outcomes[key].valueCents / outcomes.earliest.valueCents - 1) * 100)
  }));
  const scenario = (key, sample) => sample.length ? {
    key, count: sample.length,
    means: policies.map((_, i) => sample.reduce((sum, row) => sum + row.edges[i], 0) / sample.length)
  } : null;

  const phases = Array.from({ length: stride }, (_, phase) => scenario(phase, rows.filter(({ start }) => start % stride === phase)))
    .filter(Boolean);
  const omission = OMIT_LENGTHS.map((length) => {
    const samples = [];
    for (let first = 0; first + length <= dealingDates.length; first++) {
      const last = first + length - 1;
      // Remove a lot if any part of its valuation window touches the omitted sessions.
      const report = scenario({ from: dealingDates[first], through: dealingDates[last] },
        rows.filter(({ start, end }) => end < first || start > last));
      if (report) samples.push(report);
    }
    return { omittedSessions: length, ...summarize(samples, policies) };
  });
  return {
    version: "southern-i-arrival-blocks-v1", scope: "historical_sensitivity_not_confidence_intervals",
    disjointPhases: { stride, ...summarize(phases, policies) }, omissions: omission
  };
}

module.exports = { buildArrivalBlockAudit };
