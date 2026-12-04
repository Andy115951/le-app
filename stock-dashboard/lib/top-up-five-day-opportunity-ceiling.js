const { fillTrace } = require("./top-up-burst-study");
const { auditFillFriction } = require("./top-up-five-day-fill-friction");

const MAX = 5, COSTS = [0, 10], EPS = 1e-8;
const MENUS = ["releaseOnly", "allowCancel", "allFundingMonths"];

function auditOpportunityCeiling({ rows, deposits, endIndex, budgetCents, protocol, releases }) {
  if (!deposits.length || releases.length !== deposits.length ||
      releases.some((lag) => !Number.isInteger(lag) || lag < 0 || lag > MAX)) {
    throw new Error("Use one observed release choice from 0 to 5 per funded month");
  }
  const mark = rows[endIndex].nav, own = 1 + protocol.purchaseFeeBps / 10000;
  const priced = [];
  for (const [i, { index }] of deposits.entries()) {
    const next = deposits[i + 1]?.index ?? endIndex + 1;
    const plan = rows.slice(index, next).map((row, j) => ({ ...row, i: j, deposit: j === 0 }));
    const traces = Array.from({ length: MAX + 1 }, (_, lag) => fillTrace(plan, budgetCents, protocol, [lag]));
    if (traces.some(({ invested }) => invested !== budgetCents)) return { status: "nonseparable_full_action_menu" };
    priced.push(traces.map((trace, lag) => ({ lag, raw: trace.markedFundCents * mark / plan.at(-1).nav,
      moved: trace.amounts.reduce((sum, n, j) => sum + Math.max(0, n - traces[0].amounts[j]) * mark / own / plan[j].nav, 0) })));
  }
  const base = priced.reduce((sum, row) => sum + row[0].raw, 0);
  const scenarios = COSTS.map((bps) => {
    const value = ({ raw, moved }) => raw - moved * bps / (10000 + bps);
    const edge = (paths) => 100 * (paths.reduce((sum, row) => sum + value(row), 0) / base - 1);
    const original = priced.map((row, i) => row[releases[i]]);
    const paths = Object.fromEntries(MENUS.map((name) => [name, priced.map((row, i) => {
      const candidates = name === "allFundingMonths" || (name === "allowCancel" && releases[i]) ? row :
        releases[i] ? row.slice(1) : row.slice(0, 1);
      return candidates.reduce((best, choice) => value(choice) > value(best) ? choice : best);
    })]));
    const ceilings = Object.fromEntries(Object.entries(paths).map(([name, list]) => [name, edge(list)]));
    const observed = edge(original);
    if (ceilings.releaseOnly + EPS < observed || ceilings.allowCancel + EPS < ceilings.releaseOnly ||
        ceilings.allFundingMonths + EPS < ceilings.allowCancel) {
      throw new Error("Relaxing the exact historical menu cannot reduce the ceiling");
    }
    return { bps, observed, paths, ceilings };
  });
  const witnesses = auditFillFriction({ rows, deposits, endIndex, budgetCents, protocol,
    strategies: { actual: releases, ...Object.fromEntries(scenarios.flatMap(({ bps, paths }) =>
      MENUS.map((name) => [name + bps, paths[name].map(({ lag }) => lag)]))) } });
  const replayEdge = (key, bps) => witnesses.results?.[key]?.edgeVsEarliest.find((p) => p.bps === bps)?.edgePercent;
  for (const { bps, observed, ceilings } of scenarios) {
    const checks = [[replayEdge("actual", bps), observed], ...Object.entries(ceilings).map(([name, value]) => [replayEdge(name + bps, bps), value])];
    if (witnesses.status !== "priced" || checks.some(([a, b]) => !Number.isFinite(a) || Math.abs(a - b) > EPS)) {
      throw new Error("Exact opportunity ceiling did not reproduce on the full shared queue");
    }
  }
  return { status: "exact_historical_future_knowledge_ceiling", initialWaitMonths: releases.filter(Boolean).length,
    byCost: scenarios.map(({ bps, observed, ceilings, paths }) => ({ bps, observedPercent: observed, ceilingsPercent: ceilings,
      releaseOnlyGainPoints: ceilings.releaseOnly - observed, extraCancellationGainPoints: ceilings.allowCancel - ceilings.releaseOnly,
      extraEntrySelectionGainPoints: ceilings.allFundingMonths - ceilings.allowCancel,
      newWaitMonthsAtFullCeiling: paths.allFundingMonths.filter(({ lag }, i) => lag && !releases[i]).length })) };
}

module.exports = { auditOpportunityCeiling };
