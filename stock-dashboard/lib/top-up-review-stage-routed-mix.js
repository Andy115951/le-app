const { fitStageSubset } = require("./top-up-review-stage-mix");

const BASE = "fixed:0:0", STATES = [15, 20], EPS = 1e-8;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const BASE_ROUTE = Object.fromEntries(STATES.map((stage) => [stage, BASE]));

function weakestRoutedMix(cohorts, weights, allowOneRestore) {
  let worst = null;
  for (const { id, rounds } of cohorts) {
    const values = rounds.map(({ initialStage, lanes }) => {
      const branch = Object.entries(weights[initialStage]);
      return lanes.reduce((best, row, lane) => {
        const edge = sum(branch.map(([key, w]) => w * row[key]));
        return !best || edge < best.edge ? { edge, lane } : best;
      }, null);
    });
    const skip = allowOneRestore ? values.reduce((best, { edge }, i) =>
      edge > (values[best]?.edge ?? 0) ? i : best, -1) : -1;
    const edgePercent = sum(values.map(({ edge }, i) => i === skip ? 0 : edge)) / rounds.length;
    if (!worst || edgePercent < worst.edgePercent) worst = { id, skip, edgePercent, lanes: values.map(({ lane }) => lane) };
  }
  return worst;
}

function solveRoutedMix(cohorts, keys, allowOneRestore) {
  if (!cohorts.length || cohorts.some(({ rounds }) => !rounds.length)) return null;
  const byId = new Map(cohorts.map((group) => [group.id, group.rounds]));
  if (keys[0] !== BASE || byId.size !== cohorts.length || new Set(keys).size !== keys.length ||
      cohorts.some(({ rounds }) => rounds.some(({ initialStage, lanes }) => !STATES.includes(initialStage) ||
        !lanes.length || lanes.some((lane) => lane[BASE] !== 0 || keys.some((key) => !Number.isFinite(lane[key])))))) {
    throw new Error("Stage routing needs both first-review branches and finite matched payoff lanes");
  }
  const describe = ({ id, skip, lanes, edgePercent }) => ({
    cohort: id, restored: skip < 0 ? null : byId.get(id)[skip].episode,
    ...(edgePercent === undefined ? {} : { edgePercent }),
    lanes: lanes.map((lane, i) => ({ episode: byId.get(id)[i].episode, lane }))
  });
  const scenarios = [], seen = new Set();
  const addScenario = ({ id, skip, lanes }) => {
    const key = `${id}:${skip}:${lanes.join(",")}`;
    if (seen.has(key)) throw new Error("Stage routing separation repeated a certified path");
    seen.add(key);
    const rounds = byId.get(id);
    const contributions = Object.fromEntries(STATES.map((stage) => {
      const rows = rounds.flatMap(({ initialStage, lanes: roundLanes }, i) =>
        initialStage === stage && i !== skip ? [roundLanes[lanes[i]]] : []);
      return [stage, Object.fromEntries(keys.map((k) => [k, sum(rows.map((row) => row[k])) / rounds.length]))];
    }));
    scenarios.push({ id, skip, lanes, contributions });
  };
  for (const { id, rounds } of cohorts) addScenario({ id, skip: -1, lanes: rounds.map(() => 0) });
  const routes = new Map([["earliest", BASE_ROUTE]]);
  const scoreRoute = (route, { contributions }) => sum(STATES.map((stage) => contributions[stage][route[stage]]));
  const marginals = (weights) => Object.fromEntries(STATES.map((stage) => {
    const row = {};
    for (const [id, weight] of Object.entries(weights)) {
      const key = routes.get(id)[stage];
      row[key] = (row[key] ?? 0) + weight;
    }
    return [stage, row];
  }));

  for (let i = 0; i < 1000; i++) {
    const fit = routes.size === 1 ? { weights: { earliest: 1 }, achievedPercent: 0,
      scenarioWeights: scenarios.map(() => 1 / scenarios.length) } :
      fitStageSubset(Object.fromEntries([...routes].map(([id, route]) => [id, scenarios.map((s) => scoreRoute(route, s))])));
    let upperPercent = 0;
    const challenger = {};
    // For a fixed dual certificate the two branch choices are separable.
    for (const stage of STATES) {
      let winner = BASE, best = 0;
      for (const key of keys) {
        const value = sum(scenarios.map(({ contributions }, j) => contributions[stage][key] * fit.scenarioWeights[j]));
        if (value > best) { best = value; winner = key; }
      }
      challenger[stage] = winner;
      upperPercent += best;
    }
    if (upperPercent - fit.achievedPercent > EPS / 4) {
      const id = JSON.stringify(challenger);
      if (routes.has(id)) throw new Error("Stage routing needs a new challenger policy");
      routes.set(id, challenger);
      continue;
    }
    const weights = marginals(fit.weights);
    const worst = weakestRoutedMix(cohorts, weights, allowOneRestore);
    if (upperPercent - worst.edgePercent > EPS) { addScenario(worst); continue; }
    if (Math.abs(upperPercent - worst.edgePercent) > EPS ||
        Math.abs(sum(fit.scenarioWeights) - 1) > EPS || fit.scenarioWeights.some((v) => v < 0) ||
        STATES.some((stage) => Math.abs(sum(Object.values(weights[stage])) - 1) > EPS)) {
      throw new Error("Full stage routing certificate disagrees with its feasible allocation");
    }
    return { weights, upperPercent, achievedPercent: worst.edgePercent, exploredRoutes: routes.size,
      worst: describe(worst), certificate: scenarios.flatMap((scenario, j) => fit.scenarioWeights[j] > 0 ?
        [{ ...describe(scenario), weight: fit.scenarioWeights[j] }] : []) };
  }
  throw new Error("Stage routing did not converge to its certified bound");
}

function auditRoutedMix(calibration, later, keys) {
  const cohorts = Object.entries(later).map(([id, rounds]) => ({ id, rounds }));
  const withoutSouthern = cohorts.filter(({ id }) => id !== "southern");
  return { observableState: "first_funded_review_level_fixed_for_whole_episode", stages: STATES,
    ...Object.fromEntries([false, true].map((restore) => {
      const fitted = solveRoutedMix([{ id: "calibration", rounds: calibration }], keys, restore);
      return [restore ? "oneRoundRestored" : "noSkip", { fitted,
        frozenHoldouts: Object.fromEntries(cohorts.map((cohort) => [cohort.id,
          fitted && cohort.rounds.length ? weakestRoutedMix([cohort], fitted.weights, restore).edgePercent : null])),
        pooledHindsight: solveRoutedMix(cohorts, keys, restore),
        withoutSingleRoundSouth: solveRoutedMix(withoutSouthern, keys, restore) }];
    })) };
}

module.exports = { auditRoutedMix, solveRoutedMix, weakestRoutedMix };
