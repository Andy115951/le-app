const BASE = "fixed:0:0", STATES = [15, 20], BUDGETS = [0, 0.05, 0.10, 0.25, 0.50], EPS = 1e-8;

function makePanels(panels, keys, signs = null) {
  return Object.entries(panels).map(([id, rounds]) => {
    const summaries = STATES.map((stage) => {
      const selected = rounds.filter(({ initialStage }) => initialStage === stage);
      return Object.fromEntries(keys.map((key) => {
        let timely = 0, weakest = 0, bestTimely = 0, bestWeakest = 0;
        for (const { episode, lanes } of selected) {
          const sign = signs?.get(episode) ?? 1;
          const a = sign * lanes[0]?.[key], b = Math.min(...lanes.map((row) => sign * row[key]));
          if (!Number.isFinite(a) || !Number.isFinite(b)) throw new Error("Terminal frontier needs matched finite payoff lanes");
          timely += a;
          weakest += b;
          bestTimely = Math.max(bestTimely, a);
          bestWeakest = Math.max(bestWeakest, b);
        }
        return [key, [timely, weakest, bestTimely, bestWeakest]];
      }));
    });
    if (rounds.some(({ initialStage }) => !STATES.includes(initialStage))) throw new Error("Unknown first review stage");
    return { id, n: rounds.length, summaries };
  });
}

function measure(panel, left, right, restore) {
  if (!panel.n) return null;
  const a = panel.summaries[0][left], b = panel.summaries[1][right];
  return {
    timelyPercent: (a[0] + b[0] - (restore ? Math.max(a[2], b[2]) : 0)) / panel.n,
    weakestPercent: (a[1] + b[1] - (restore ? Math.max(a[3], b[3]) : 0)) / panel.n
  };
}

function chooseFrontier(panels, keys, restore, routed) {
  if (!panels.length || panels.some(({ n }) => !n)) return null;
  const active = STATES.map((_, i) => {
    const seen = new Set();
    return keys.filter((key) => {
      const sig = JSON.stringify(panels.map(({ summaries }) => summaries[i][key]));
      if (seen.has(sig)) return false;
      seen.add(sig);
      return true;
    });
  });
  const best = BUDGETS.map(() => ({ timelyPercent: 0, weakestPercent: 0, rule15: BASE, rule20: BASE }));
  const add = (rule15, rule20) => {
    let timelyPercent = Infinity, weakestPercent = Infinity;
    for (const panel of panels) {
      const view = measure(panel, rule15, rule20, restore);
      timelyPercent = Math.min(timelyPercent, view.timelyPercent);
      weakestPercent = Math.min(weakestPercent, view.weakestPercent);
    }
    for (const [i, budget] of BUDGETS.entries()) {
      if (weakestPercent < -budget - EPS) continue;
      if (timelyPercent > best[i].timelyPercent + EPS || (Math.abs(timelyPercent - best[i].timelyPercent) <= EPS &&
          weakestPercent > best[i].weakestPercent + EPS)) best[i] = { timelyPercent, weakestPercent, rule15, rule20 };
    }
  };
  if (routed) for (const left of active[0]) for (const right of active[1]) add(left, right);
  else for (const key of keys) add(key, key);
  return { candidatePairs: routed ? active[0].length * active[1].length : keys.length,
    points: best.map((w, i) => ({ maximumWeakestLossPercent: BUDGETS[i], ...w })) };
}

function auditTerminalFrontier(training, holdouts, keys) {
  if (keys[0] !== BASE || new Set(keys).size !== keys.length ||
      [training, ...Object.values(holdouts)].some((rounds) =>
        rounds.some(({ lanes }) => lanes.some((row) => row[BASE] !== 0)))) {
    throw new Error("Terminal frontier needs a zero earliest benchmark");
  }
  const train = makePanels({ train: training }, keys);
  const test = makePanels(holdouts, keys);
  const omit = test.filter(({ id }) => id !== "southern");
  return { scope: "optimal_fixed_and_observable_routed_timely_terminal_shares_with_weakest_access_loss_budget",
    stress: Object.fromEntries([false, true].map((restore) => [
      restore ? "oneRoundRestored" : "noRestore", Object.fromEntries([false, true].map((routed) => {
        const solved = chooseFrontier(train, keys, restore, routed);
        const fitted = solved && { ...solved, points: solved.points.map((point) => ({
          ...point, frozenHoldouts: Object.fromEntries(test.map((panel) => {
            const value = measure(panel, point.rule15, point.rule20, restore);
            return [panel.id, value && { ...value,
              respectsLossBudget: value.weakestPercent >= -point.maximumWeakestLossPercent - EPS }];
          }))
        })) };
        return [routed ? "byFirstStage" : "shared", { fitted, hindsightAll: chooseFrontier(test, keys, restore, routed),
          hindsightOutsideSouthern: chooseFrontier(omit, keys, restore, routed) }];
      }))
    ])) };
}

module.exports = { auditTerminalFrontier, makePanels, chooseFrontier, measure, BUDGETS };
