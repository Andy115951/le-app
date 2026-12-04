const { netEdge } = require("./top-up-joint-friction");
const { preparePanel, panelScore, choose } = require("./top-up-review-stage-unit-weight");

const BASE = "fixed:0:0", FEES = [0, 5, 10, 25, 50], FIT_FEE = 10, EPS = 1e-8;

function repriceUnitCosts(rows, keys, premium) {
  return rows.map((row) => {
    if (row.lanes.length !== row.costLanes?.length) throw new Error("Each dated payoff needs its matched cost exposure");
    const lanes = row.costLanes.map((costs, i) => Object.fromEntries(keys.map((id) => {
      const [gross, exposure] = costs[id] ?? [];
      if (!Number.isFinite(gross) || !Number.isFinite(exposure) || exposure < 0 ||
          !Number.isFinite(row.lanes[i][id]) || Math.abs(netEdge(gross, exposure, 0, FIT_FEE, 0) - row.lanes[i][id]) > EPS ||
          (id === BASE && (gross !== 0 || exposure !== 0))) throw new Error("Cost exposure must reproduce the locked 10 bp payoff");
      return [id, netEdge(gross, exposure, 0, premium, 0)];
    })));
    return { ...row, lanes };
  });
}

function auditUnitFriction(training, later, keys) {
  const train = preparePanel(repriceUnitCosts(training, keys, FIT_FEE), "earliestUnits", keys);
  const samples = FEES.map((premiumBps) => [premiumBps, Object.fromEntries(Object.entries(later)
    .map(([id, rows]) => [id, preparePanel(repriceUnitCosts(rows, keys, premiumBps), "earliestUnits", keys)]))]);
  const stress = Object.fromEntries([false, true].map((restore) => [
    restore ? "oneRoundRestored" : "noRestore", Object.fromEntries([false, true].map((routed) => {
      const fitted = choose([train], keys, routed, restore);
      const curve = samples.map(([premiumBps, panels]) => {
        const outside = Object.entries(panels).filter(([id]) => id !== "southern").map(([, row]) => row);
        return { premiumBps, frozen: Object.fromEntries(Object.entries(panels).map(([name, panel]) => [name,
          fitted ? panelScore(panel, [fitted.rule15, fitted.rule20], restore) : null])),
          hindsightAll: choose(Object.values(panels), keys, routed, restore),
          hindsightOutsideSouthern: choose(outside, keys, routed, restore) };
      });
      for (const field of ["hindsightAll", "hindsightOutsideSouthern"]) {
        if (curve.some((row, i) => i && row[field] && curve[i - 1][field] &&
          row[field].weakestPercent > curve[i - 1][field].weakestPercent + EPS)) {
          throw new Error("More friction cannot improve the finite-menu optimum");
        }
      }
      for (const name of Object.keys(later)) if (curve.some((row, i) => i && row.frozen[name] && curve[i - 1].frozen[name] &&
        row.frozen[name].weakestPercent > curve[i - 1].frozen[name].weakestPercent + EPS)) {
        throw new Error("Repricing must keep every frozen order unchanged");
      }
      return [routed ? "byFirstStage" : "shared", { fitted, curve }];
    }))
  ]));
  return { scope: "same_fills_repriced_net_total_units_at_hypothetical_move_costs", fitPremiumBps: FIT_FEE, stress };
}

module.exports = { auditUnitFriction, repriceUnitCosts };
