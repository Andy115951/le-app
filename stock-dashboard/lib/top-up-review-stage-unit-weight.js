const BASE = "fixed:0:0", EPS = 1e-8, STOP = 1e-10;
const kinds = ["equalEpisode", "principal", "earliestUnits"];
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

function weakestWeighted(panels, restore) {
  if (!panels.length) return null;
  let ratio = 0;
  for (let step = 0; step < 200; step++) {
    let gain = 0, total = 0, change = 0, replace = null;
    for (const lanes of panels) {
      let pick, earliest, pickGap = Infinity, earliestGap = Infinity;
      // At a trial ratio, the residual is additive even when cutoff changes the denominator.
      for (const lane of lanes) {
        const edgeGap = lane.weight * (lane.edge - ratio);
        if (edgeGap < pickGap) { pick = lane; pickGap = edgeGap; }
        const baseGap = -lane.weight * ratio;
        if (restore && baseGap < earliestGap) { earliest = lane; earliestGap = baseGap; }
      }
      total += pick.weight;
      gain += pick.weight * pick.edge;
      const delta = earliestGap - pickGap;
      if (restore && delta < change) { change = delta; replace = [pick, earliest]; }
    }
    if (replace) {
      const [pick, earliest] = replace;
      total += earliest.weight - pick.weight;
      gain -= pick.edge * pick.weight;
    }
    const next = gain / total;
    if (Math.abs(next - ratio) <= STOP) return next;
    ratio = next;
  }
  throw new Error("Weighted share bounds did not converge on the independent cutoff scenarios");
}

function preparePanel(rows, basis, keys, keysByStage = [keys, keys]) {
  return { n: rows.length, groups: [15, 20].map((stage) => rows.filter(({ initialStage }) => initialStage === stage)
    .map(({ lanes, laneBaselineUnits, fundedPrincipalCents }) => lanes.map((lane, i) => {
      const weight = basis === "earliestUnits" ? laneBaselineUnits?.[i] : basis === "principal" ? fundedPrincipalCents : 1;
      if (!(Number.isFinite(weight) && weight > 0) ||
          keysByStage[stage === 15 ? 0 : 1].some((key) => !Number.isFinite(lane[key])) || lane[BASE] !== 0) {
        throw new Error("Need matched finite edges, positive weights and zero earliest");
      }
      return { weight, lane };
    }))) };
}

function panelScore({ n, groups }, rules, restore) {
  if (!n) return null;
  const roundLanes = groups.flatMap((rows, stage) => rows.map((lanes) => lanes.map(({ weight, lane }) =>
    ({ weight, edge: lane[rules[stage]] }))));
  const timelyUnits = roundLanes.map((lanes) => lanes[0]);
  const timelyWeighted = timelyUnits.map(({ weight, edge }) => weight * edge);
  return { timelyPercent: (sum(timelyWeighted) - (restore ? Math.max(0, ...timelyWeighted) : 0)) /
      sum(timelyUnits.map(({ weight }) => weight)),
    weakestPercent: weakestWeighted(roundLanes, restore) };
}

function choose(panels, keys, routed, restore, keysByStage = [keys, keys]) {
  if (!panels.length || panels.some(({ n }) => !n)) return null;
  let best = { rule15: BASE, rule20: BASE, weakestPercent: 0 };
  const offer = (rule15, rule20) => {
    let edge = Infinity;
    for (const panel of panels) {
      edge = Math.min(edge, panelScore(panel, [rule15, rule20], restore).weakestPercent);
      if (edge <= best.weakestPercent + EPS) return;
    }
    best = { rule15, rule20, weakestPercent: edge };
  };
  if (!routed) for (const id of keys) offer(id, id);
  else {
    const distinct = [0, 1].map((stage) => {
      const seen = new Set();
      return keysByStage[stage].filter((key) => {
        const signature = JSON.stringify(panels.flatMap(({ groups }) => groups[stage].flatMap((lanes) =>
          lanes.map(({ lane }) => lane[key]))));
        if (seen.has(signature)) return false;
        seen.add(signature);
        return true;
      });
    });
    for (const left of distinct[0]) for (const right of distinct[1]) offer(left, right);
  }
  return best;
}

function auditUnitWeights(training, later, keys) {
  if (keys[0] !== BASE || new Set(keys).size !== keys.length ||
      [training, ...Object.values(later)].some((rows) => rows.some(({ initialStage, lanes, laneBaselineUnits }) =>
        ![15, 20].includes(initialStage) || !lanes.length || lanes.length !== laneBaselineUnits?.length))) {
    throw new Error("Unit-weight audit needs matched baselines for each stage and cutoff");
  }
  return { scope: "historical_equal_episode_principal_and_same_instrument_net_unit_weighting",
    weights: Object.fromEntries(kinds.map((basis) => {
      const fitted = preparePanel(training, basis, keys);
      const named = Object.fromEntries(Object.entries(later).map(([id, rounds]) => [id, preparePanel(rounds, basis, keys)]));
      const withoutSouthern = Object.entries(named).filter(([id]) => id !== "southern").map(([, cohort]) => cohort);
      const stress = Object.fromEntries([false, true].map((restore) => [
        restore ? "oneRoundRestored" : "noRestore", Object.fromEntries([false, true].map((routed) => {
          const pick = choose([fitted], keys, routed, restore);
          return [routed ? "byFirstStage" : "shared", { fitted: pick,
            frozenHoldouts: Object.fromEntries(Object.entries(named).map(([id, panel]) => [id, pick ?
              panelScore(panel, [pick.rule15, pick.rule20], restore) : null])),
            hindsightAll: choose(Object.values(named), keys, routed, restore),
            hindsightOutsideSouthern: choose(withoutSouthern, keys, routed, restore) }];
        }))
      ]));
      return [basis, stress];
    })) };
}

module.exports = { auditUnitWeights, weakestWeighted, preparePanel, panelScore, choose };
