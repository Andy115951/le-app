const { fitStageSubset } = require("./top-up-review-stage-mix");
const { isDate } = require("./drawdown-vxn-study");

const PHASES = ["01", "14", "28"], EPS = 1e-7;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

function annualMixPanel(report, { includeOpportunity = false } = {}) {
  const replay = report?.annualPaydayTransfer;
  if (replay?.scope !== "matched_month_same_mark_historical_payday_stress_not_a_payday_recommendation" ||
      replay.verifiedDay28Replay !== true || replay.phases?.join() !== PHASES.join()) {
    throw new Error("Use the matched three-phase annual replay");
  }
  const rows = [];
  function add(block, source, cap) {
    for (const [year, data] of Object.entries(block)) {
      if (!/^\d{4}$/.test(year) || !data.months.length || data.months.length > 12 || !data.months.every((month, i) =>
        isDate(month + "-01") && month.slice(0, 4) === year && (!i || month > data.months[i - 1])) ||
        !isDate(data.mark) || data.mark.slice(0, 4) !== year || data.mark < data.months.at(-1) + "-01" ||
        data.pathsPerPhase !== 2 ** data.months.length) throw new Error("Each funding-year cohort must settle within that year");
      for (const [lot, rules] of Object.entries(data.byLot)) for (const phase of PHASES) {
        const owned = data.twoQuarterByLot?.[lot]?.[phase];
        if (owned?.settledPaths !== data.pathsPerPhase || owned?.paths !== data.pathsPerPhase) {
          throw new Error("Use the fully matched two-quarter report");
        }
        const { halfBlind: blind, quarterBlind, quarterSignal } = owned;
        const edges = { executeEarliest: 0, blind, quarterBlind, quarterSignal };
        for (const [key, rule] of Object.entries(rules)) {
          const cell = rule.margins[phase];
          if (!cell || ![blind, cell.vsEarliestPercent, cell.vsFirstEligiblePoints].every(Number.isFinite) ||
              Math.abs(cell.vsEarliestPercent - blind - cell.vsFirstEligiblePoints) > EPS || Object.hasOwn(edges, key)) {
            throw new Error("Candidate annual scores must use the identical earliest and blind controls");
          }
          edges[key] = cell.vsEarliestPercent;
        }
        if (!Object.values(edges).every(Number.isFinite)) throw new Error("A missing strategy cannot enter a matched mixture");
        const opportunity = includeOpportunity ? Math.max(owned.halfOracle, owned.quarterOracle) : null;
        if (includeOpportunity && (![owned.halfOracle, owned.quarterOracle].every(Number.isFinite) ||
            Math.max(...Object.values(edges)) > opportunity + EPS)) {
          throw new Error("Use the matched feasible hindsight bounds for this action menu");
        }
        rows.push({ source, modeledGrossCapCents: cap, year: Number(year), lotCents: Number(lot), phase, mark: data.mark, edges,
          ...(includeOpportunity ? { opportunity } : {}) });
      }
    }
  }
  add(replay.southern, "southern", null);
  for (const [cap, funds] of Object.entries(replay.proxy)) for (const [fund, years] of Object.entries(funds)) add(years, fund, Number(cap));
  const keys = Object.keys(rows[0]?.edges ?? {}).sort().join();
  if (!keys || rows.some(({ edges }) => Object.keys(edges).sort().join() !== keys)) {
    throw new Error("All mixture scenarios must offer the same annual policies");
  }
  return rows;
}

function scoreAnnualMixture(rows, weights, jointly) {
  if (!rows.length || Math.abs(sum(Object.values(weights)) - 1) > EPS ||
      Object.values(weights).some((w) => !Number.isFinite(w) || w < 0)) throw new Error("Allocate all probability across the same rules");
  const scores = rows.map(({ edges, ...audit }) => {
    const values = Object.entries(weights).map(([key, weight]) => weight * edges[key]);
    if (!values.every(Number.isFinite)) throw new Error("Cannot evade a missing policy outcome");
    return { ...audit, edgePoints: sum(values) - (jointly ? Math.max(0, edges.blind) : 0) };
  });
  const worst = scores.reduce((a, b) => a.edgePoints <= b.edgePoints ? a : b);
  return { lowestMarginPoints: worst.edgePoints, bestMarginPoints: Math.max(...scores.map(({ edgePoints }) => edgePoints)),
    negativeScenarios: scores.filter(({ edgePoints }) => edgePoints < -EPS).length, worst };
}

function certifyAnnualMixture(rows, jointly) {
  if (!rows.length) throw new Error("Need a nonempty comparison panel");
  const keys = Object.keys(rows[0].edges);
  if (!keys.includes("executeEarliest") || !keys.includes("blind") || rows.some(({ edges }) =>
    edges.executeEarliest !== 0 || !keys.every((key) => Number.isFinite(edges[key])))) throw new Error("Need paired complete strategy outcomes");
  const raw = Object.fromEntries(keys.map((key) => [key, rows.map(({ edges }) =>
    edges[key] - (jointly ? Math.max(0, edges.blind) : 0))]));
  // Shift all real actions above zero so the LP's artificial zero fallback never enters the solution.
  const shift = Math.max(0, -Math.min(...Object.values(raw).flat())) + 1;
  const matrix = { earliest: rows.map(() => 0), ...Object.fromEntries(keys.map((key) => [key, raw[key].map((x) => x + shift)])) };
  const { weights, scenarioWeights, upperPercent } = fitStageSubset(matrix);
  const { earliest: dummy, ...chosen } = weights;
  if ((dummy ?? 0) > EPS) throw new Error("The artificial zero policy cannot be allocated");
  const upper = Math.max(...keys.map((key) => sum(raw[key].map((edge, i) => edge * scenarioWeights[i]))));
  const result = scoreAnnualMixture(rows, chosen, jointly);
  if (Math.abs(upper - (upperPercent - shift)) > EPS || Math.abs(upper - result.lowestMarginPoints) > EPS) {
    throw new Error("The full mixture must reconcile to its certificate");
  }
  const certificate = rows.flatMap(({ edges, ...row }, i) => scenarioWeights[i] > 0 ? [{ ...row, weight: scenarioWeights[i] }] : []);
  const bestPure = keys.map((rule) => ({ rule, ...scoreAnnualMixture(rows, { [rule]: 1 }, jointly) }))
    .reduce((a, b) => a.lowestMarginPoints >= b.lowestMarginPoints ? a : b);
  return { weights: chosen, ...result, bestPure, certifiedUpperPoints: upper, certificate };
}

function auditAnnualMixCertificate(report) {
  const rows = annualMixPanel(report);
  const years = [...new Set(rows.map(({ year }) => year))].sort(), latest = years.at(-1);
  const prior = rows.filter(({ year, mark }) => year < latest && mark < latest + "-01-01");
  const target = rows.filter(({ year }) => year === latest);
  const trainThenTest = (jointly) => {
    const fit = certifyAnnualMixture(prior, jointly);
    return { trained: fit, test: scoreAnnualMixture(target, fit.weights, jointly) };
  };
  return { scope: "historical_fixed_year_policy_probability_mixtures_not_orders_or_prospective", scenarios: rows.length,
    policies: Object.keys(rows[0].edges).length, years, latest,
    hindsight: { versusEarliest: certifyAnnualMixture(rows, false), versusBoth: certifyAnnualMixture(rows, true) },
    chronological: { versusEarliest: trainThenTest(false), versusBoth: trainThenTest(true) } };
}

module.exports = { annualMixPanel, scoreAnnualMixture, certifyAnnualMixture, auditAnnualMixCertificate };
