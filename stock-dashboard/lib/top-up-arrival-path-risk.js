const { fillTrace } = require("./top-up-burst-study");

const EPS = 1e-8, EARLY = 5;
const mean = (xs) => xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
const range = (xs) => xs.length ? [Math.min(...xs), Math.max(...xs)] : null;

function replayArrivalPath(days, lag, protocol, expected) {
  const principal = protocol.budgetCents;
  const plan = days.map(({ nav, netCapacityCents: headroom, minOrderCents }, i) =>
    ({ i, nav, headroom, minOrderCents, deposit: i === 0 }));
  if (days.length !== protocol.waitSessions + 1 || days.length <= EARLY || !Number.isInteger(lag) || lag < 0 || lag > EARLY ||
      plan.some(({ nav, headroom }) => !Number.isFinite(nav) || nav <= 0 || !Number.isSafeInteger(headroom) || headroom < 0)) {
    throw new Error("Entry path needs the full window, known capacity and a release by day five");
  }
  const trace = fillTrace(plan, principal, protocol, [lag]);
  const fee = 1 + protocol.purchaseFeeBps / 10000;
  let cash = principal, units = 0;
  const marks = trace.amounts.map((amount, i) => {
    const { nav } = plan[i];
    cash -= amount;
    units += amount / fee / nav;
    return (cash + units * nav) / principal;
  });
  if (trace.invested !== principal || trace.invested !== expected.investedCents ||
      Math.abs(marks.at(-1) * principal - expected.valueCents) > EPS * principal) {
    throw new Error("Entry risk must reconcile to the equal-principal terminal replay");
  }
  return { terminalPercent: (marks.at(-1) - 1) * 100,
    earlyLowPercent: (Math.min(1, ...marks.slice(0, EARLY + 1)) - 1) * 100,
    fullLowPercent: (Math.min(1, ...marks) - 1) * 100 };
}

function compareFixedRiskEnvelope(target, points) {
  if (!target) return null;
  const atRisk = ({ risk }) => Math.abs(risk - target.risk) <= EPS;
  const options = points.filter(atRisk).map(({ policy, terminal }) => ({ fixed: [policy], higherWeight: null, terminal }));
  for (const low of points) for (const high of points) {
    if (low.risk >= target.risk - EPS || high.risk <= target.risk + EPS) continue;
    const weight = (target.risk - low.risk) / (high.risk - low.risk);
    options.push({ fixed: [low.policy, high.policy], higherWeight: weight,
      terminal: (1 - weight) * low.terminal + weight * high.terminal });
  }
  const best = options.sort((a, b) => b.terminal - a.terminal)[0];
  return best ? { scope: "hindsight_mixture_of_separate_replays_at_same_mean_entry_loss_not_deployable",
    policies: best.fixed, higherRiskReductionWeight: best.higherWeight, matchedFullLowImprovementPoints: target.risk,
    fixedMeanTerminalEdgePercent: best.terminal, signalMinusFixedTerminalPoints: target.terminal - best.terminal } : null;
}

function summarizeArrivalPathRisk(rows, phases, episodes, policies) {
  const of = (cohort, key, field) => mean(cohort.map(({ risks, edges }) =>
    field === "terminal" ? edges[key] : risks[key][field] - risks.earliest[field]));
  const outcomes = Object.fromEntries(policies.map((key) => {
      const meanTerminalEdgePercent = of(rows, key, "terminal");
      const meanFullLowImprovementPoints = of(rows, key, "fullLowPercent");
      const sameDay = rows.map(({ risks, edges }) => ({ terminal: edges[key], full: risks[key].fullLowPercent - risks.earliest.fullLowPercent }));
      return [key, { meanTerminalEdgePercent, meanEarlyLowImprovementPoints: of(rows, key, "earlyLowPercent"),
        meanFullLowImprovementPoints,
        terminalGiveUpPerPointOfFullLossReduction: meanFullLowImprovementPoints > EPS && meanTerminalEdgePercent < -EPS ?
          -meanTerminalEdgePercent / meanFullLowImprovementPoints : null,
        smallerFullLossLots: sameDay.filter(({ full }) => full > EPS).length,
        smallerLossAndHigherTerminalLots: sameDay.filter(({ terminal, full }) => terminal > EPS && full > EPS).length,
        smallerLossAndLowerTerminalLots: sameDay.filter(({ terminal, full }) => terminal < -EPS && full > EPS).length,
        largerLossAndLowerTerminalLots: sameDay.filter(({ terminal, full }) => terminal < -EPS && full < -EPS).length,
        fullLossImprovementRangePointsAcrossPhases: range([...phases.values()].map((group) => of(group, key, "fullLowPercent"))),
        equalEpisodeFullLowImprovementPoints: mean([...episodes.values()].map((group) => of(group, key, "fullLowPercent"))) }];
  }));
  const point = (key) => ({ policy: key, risk: outcomes[key].meanFullLowImprovementPoints, terminal: outcomes[key].meanTerminalEdgePercent });
  return { scope: "worst_extra_lot_mark_vs_own_principal_not_portfolio_drawdown", earlyThroughDealingDay: EARLY,
    earliest: { meanEarlyLowPercent: mean(rows.map(({ risks }) => risks.earliest.earlyLowPercent)),
      meanFullLowPercent: mean(rows.map(({ risks }) => risks.earliest.fullLowPercent)) },
    policies: outcomes, majorityVsSameRiskFixed: rows.length && outcomes.majority && outcomes.fixedOne && outcomes.fixedFive ?
      compareFixedRiskEnvelope(point("majority"), [{ policy: "earliest", risk: 0, terminal: 0 }, point("fixedOne"), point("fixedFive")]) : null };
}

module.exports = { replayArrivalPath, summarizeArrivalPathRisk, compareFixedRiskEnvelope };
