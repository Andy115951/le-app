const { KNOWN } = require("./top-up-shortlist-comparison");
const { pairedBlockBands } = require("./top-up-paired-block-bands");

const MIN_YEARS = 12;
const PHASES = ["1", "14", "28"];
const METRICS = ["mean", ...PHASES];
const CHALLENGERS = KNOWN.slice(1);
const MARGINS_BPS = [10, 25];
const EPS = 1e-8;
const keyOf = (policy, phase) => `${policy}:${phase}`;

function classifyBands(bands, marginBps) {
  if (bands.some((band) => !band)) return "unresolved";
  const margin = marginBps / 100;
  if (bands.every(([lower]) => lower > margin)) return "materially_ahead";
  if (bands.every(([, upper]) => upper < -margin)) return "materially_behind";
  if (bands.every(([lower, upper]) => lower > -margin && upper < margin)) return "within_margin";
  return "unresolved";
}

function familyUpper(rows, select) {
  const candidates = rows.map((row) => ({ policy: row.policy, upperPercent: select(row) }));
  if (candidates.some(({ upperPercent }) => upperPercent === null)) return null;
  return candidates.reduce((best, row) => row.upperPercent > best.upperPercent ? row : best);
}

function auditShortlistValue({ complete, excluded }) {
  const report = { scope: "historical_shortlist_terminal_extra_value_not_prospective",
    minimumYears: MIN_YEARS, marginsBps: MARGINS_BPS, completeYears: complete.map(({ year }) => year), excluded };
  if (excluded.length || complete.some(({ year }, i) => i && year !== complete[i - 1].year + 1)) {
    return { ...report, status: "incomplete_annual_panel" };
  }
  if (complete.length < MIN_YEARS) return { ...report, status: "insufficient_history" };
  const keys = CHALLENGERS.flatMap((policy) => METRICS.map((phase) => keyOf(policy, phase)));
  const panel = complete.map(({ policies }) => {
    const sample = {};
    for (const policy of KNOWN) {
      const { meanEdgePercent, phaseEdges } = policies[policy];
      const edges = PHASES.map((phase) => phaseEdges[phase]);
      if (![meanEdgePercent, ...edges].every(Number.isFinite) ||
          Math.abs(meanEdgePercent - edges.reduce((sum, edge) => sum + edge, 0) / PHASES.length) > EPS ||
          (policy === "earliest" && [meanEdgePercent, ...edges].some((edge) => Math.abs(edge) > EPS))) {
        throw new Error("Shortlist value audit needs matched phase edges against earliest");
      }
      if (policy !== "earliest") METRICS.forEach((metric) => {
        sample[keyOf(policy, metric)] = metric === "mean" ? meanEdgePercent : phaseEdges[metric];
      });
    }
    return sample;
  });
  const blocks = [1, 3].map((blockYears) => {
    const { draws, level, policies } = pairedBlockBands(panel, blockYears, keys);
    const candidates = CHALLENGERS.map((policy) => {
      const metrics = Object.fromEntries(METRICS.map((metric) => [metric, policies[keyOf(policy, metric)]]));
      const mean = metrics.mean.simultaneousBandPercent;
      const phases = PHASES.map((phase) => metrics[phase].simultaneousBandPercent);
      return { policy, metrics, thresholds: MARGINS_BPS.map((marginBps) => ({
        marginBps, mean: classifyBands([mean], marginBps), allPhases: classifyBands(phases, marginBps),
        materialGainRuledOutOnMean: mean ? mean[1] < marginBps / 100 : null,
        materialGainRuledOutInAtLeastOnePhase: phases.some((band) => band && band[1] < marginBps / 100)
          ? true : phases.every(Boolean) ? false : null
      })) };
    });
    return { blockYears, draws, level, candidates,
      highestMeanUpper: familyUpper(candidates, ({ metrics }) => metrics.mean.simultaneousBandPercent?.[1] ?? null),
      highestWeakestPhaseUpper: familyUpper(candidates, ({ metrics }) => {
        const bands = PHASES.map((phase) => metrics[phase].simultaneousBandPercent);
        return bands.every(Boolean) ? Math.min(...bands.map((band) => band[1])) : null;
      }) };
  });
  return { ...report, status: "scored", blocks };
}

module.exports = { auditShortlistValue, classifyBands };
