const { createEpisodeAge, depthGroups } = require("./top-up-depth-speed-profiles");
const { lockedSpeedAllocation } = require("./top-up-depth-speed-execution");
const { preparePath, prepareQueueRounds, queueScore } = require("./qdii-review-delay-queue-walk");
const { closurePaths, oneClosureAtMost } = require("./qdii-review-delay-outage");
const { firstReviewSignals } = require("./top-up-trend-study");
const { reviewCalendarFlags, calendarMergeVeto } = require("./top-up-review-calendar-merge");

const EPS = 1e-8;
const EARLIEST = { earliest: 1 };
const settings = [
  { lotCents: 4000, capCents: null },
  { lotCents: 30000, capCents: 20000 },
  { lotCents: 80000, capCents: 20000 }
];
const GROUPS_BY_STAGE = [["15fast", "15slow"], ["20fast", "20slow"]];

function* permutations(values) {
  if (!values.length) { yield []; return; }
  for (const item of new Set(values)) {
    const rest = [...values];
    rest.splice(rest.indexOf(item), 1);
    for (const next of permutations(rest)) yield [item, ...next];
  }
}

function buildRoutePlacebos(rosters) {
  const names = Object.keys(rosters);
  const base = rosters[names[0]] ?? [];
  if (!base.length || base.some(({ episode }, i) => i && episode <= base[i - 1].episode) ||
      names.some((name) => rosters[name].length !== base.length ||
        rosters[name].some(({ episode, groups }, i) => episode !== base[i].episode ||
          !Array.isArray(groups) || groups.length !== 2 || !groups.some(Boolean) ||
          groups.some((group, stage) => group !== null && !GROUPS_BY_STAGE[stage].includes(group))))) {
    throw new Error("All speed placebo calendars must share the same unique chronological episodes");
  }
  const distinct = new Set();
  const strata = new Map();
  const observed = base.map(({ episode }, i) => {
    const groups = names.map((name) => rosters[name][i].groups);
    const shape = JSON.stringify(names.map((name, j) => [groups[j].map(Boolean), Boolean(rosters[name][i].calendarMerge)]));
    const signature = JSON.stringify(groups);
    if (!strata.has(shape)) strata.set(shape, []);
    strata.get(shape).push(i);
    distinct.add(signature);
    return { episode, signature };
  });
  function* assignments(stratum, route) {
    if (stratum === strata.size) { yield route.slice(); return; }
    const indices = [...strata.values()][stratum];
    for (const source of permutations(indices.map((i) => observed[i].signature))) {
      indices.forEach((i, j) => { route[i] = source[j]; });
      yield* assignments(stratum + 1, route);
    }
  }
  const routes = [];
  for (const route of assignments(0, [])) {
    if (routes.length === 10000) throw new Error("Exact speed placebo enumeration exceeds the declared limit");
    routes.push(route);
  }
  return { names, observed: observed.map(({ signature }) => signature), routes, signatures: [...distinct],
    strata: [...strata.values()].map((indices) => indices.map((i) => observed[i].episode)) };
}

function meanProfile(profiles) {
  if (!profiles.length) return EARLIEST;
  return Object.fromEntries([...new Set(profiles.flatMap(Object.keys))].map((lag) =>
    [lag, profiles.reduce((sum, profile) => sum + (profile[lag] ?? 0), 0) / profiles.length]));
}

function auditSpeedRoutePlacebo({ speed, panels, market, protocol }) {
  const age = createEpisodeAge(market);
  const allocation = lockedSpeedAllocation(speed);
  const signals = firstReviewSignals(market.filter(({ date }) => date <= speed.through), "history")
    .filter(({ date }) => date >= "2015-01-01");
  const rosters = Object.fromEntries(Object.entries(panels).map(([name, { rows, cases }]) => {
    const flags = reviewCalendarFlags(rows, signals);
    return [name, cases.filter(({ status }) => status === "matched").map((row) => ({
      episode: row.episode, groups: depthGroups(row, age, 22),
      calendarMerge: calendarMergeVeto(row, [EARLIEST, EARLIEST], flags).reviewClasses
        .some(({ kind }) => kind === "calendar_merge")
    }))];
  }));
  const design = buildRoutePlacebos(rosters);
  const observedIndex = design.routes.findIndex((route) => route.every((key, i) => key === design.observed[i]));
  if (observedIndex < 0) throw new Error("The observed speed routing must be in the placebo reference set");
  const weights = Object.fromEntries(design.signatures.map((key) => [key,
    JSON.parse(key).map((groups) => groups.map((group) => group ? allocation[group] : EARLIEST))]));
  const timing = (rounds, name, lot, profile, includeClosures) => {
    const paths = rounds.map((round, i) => preparePath(round, lot, profile(i)));
    return { regular: queueScore(name, paths, false), restored: queueScore(name, paths, true),
      ...(includeClosures ? { closureAndRestored: oneClosureAtMost(name,
        rounds.map((round, i) => closurePaths(round, lot, profile(i))), true) } : {}) };
  };
  const trials = settings.map(({ lotCents, capCents }) => {
    const includeClosures = capCents !== null;
    const prepared = prepareQueueRounds(panels, capCents ?? Infinity, lotCents, protocol, { includeClosures });
    const evaluate = (profile) => Object.fromEntries(design.names.map((name, j) =>
      [name, timing(prepared[name], name, lotCents, (i) => profile(i, j), includeClosures)]));
    const scoreDesign = (guard) => {
      const veto = (i, j, profile) => guard && rosters[design.names[j]][i].calendarMerge ? [profile[0], EARLIEST] : profile;
      const blind = design.names.map((name) => [0, 1].map((i) => meanProfile(rosters[name]
        .filter((row) => row.groups[i] && !(guard && i === 1 && row.calendarMerge))
        .map(({ groups }) => allocation[groups[i]]))));
      const placebo = design.routes.map((route) => evaluate((i, j) => veto(i, j, weights[route[i]][j])));
      const observed = placebo[observedIndex];
      const avgProfile = evaluate((i, j) => veto(i, j, blind[j]));
      const compare = (metric) => {
        const weakest = (panels) => {
          const values = Object.values(panels).map((panel) => panel[metric]?.lowerPercent);
          return values.every(Number.isFinite) ? Math.min(...values) : null;
        };
        const real = weakest(observed);
        const values = placebo.map(weakest).filter(Number.isFinite).sort((a, b) => a - b);
        return { comparable: values.length, observed: real, blind: weakest(avgProfile),
          best: values.at(-1) ?? null, worst: values[0] ?? null,
          atLeastObserved: real === null ? null : values.filter((value) => value >= real - EPS).length,
          positive: values.filter((value) => value > EPS).length };
      };
      return { observed, blind: avgProfile,
        reference: Object.fromEntries(Object.keys(Object.values(observed)[0]).map((metric) => [metric, compare(metric)])) };
    };
    return { lotCents, capCents, original: scoreDesign(false), withCalendarVeto: scoreDesign(true) };
  });
  return { scope: "retrospective_speed_assignment_placebo_same_episodes_no_refit_not_a_significance_test",
    through: speed.through, allocation, roster: rosters, strata: design.strata, permutations: design.routes.length,
    trials };
}

module.exports = { buildRoutePlacebos, meanProfile, auditSpeedRoutePlacebo };
