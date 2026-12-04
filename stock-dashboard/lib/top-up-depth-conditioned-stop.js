const { releaseMatrix } = require("./top-up-normalized-one-day-ceiling");
const { depthTimingPlacebo } = require("./top-up-depth-placebo");
const { fitCashDuration, compareCashDuration } = require("./top-up-cash-duration-control");

const MAX_WAIT = 5, MIN_LOTS = 12, MIN_DEEP_EPISODES = 3, EPS = 1e-8;
const DIRECTIONS = ["down", "notDown"];
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const kind = ({ band }) => band === "under10" ? "shallow" : "deep";

function depthRelease(active, rules, start = 0) {
  for (let day = start; day < MAX_WAIT; day++) {
    const label = active[day];
    if (!rules[day][label.direction][kind(label)].wait) return day;
  }
  return MAX_WAIT;
}

function fitDepthStop(lots, parentRules) {
  const rules = Array(MAX_WAIT);
  for (let day = MAX_WAIT - 1; day >= 0; day--) {
    rules[day] = Object.fromEntries(DIRECTIONS.map((name) => {
      const groups = Object.fromEntries(["shallow", "deep"].map((state) => [state, lots.filter(({ active }) =>
        active[day].direction === name && kind(active[day]) === state)]));
      const episodes = new Set(groups.deep.map(({ active }) => active[day].episode).filter(Boolean));
      const split = groups.shallow.length >= MIN_LOTS && groups.deep.length >= MIN_LOTS && episodes.size >= MIN_DEEP_EPISODES;
      return [name, { split, deepEpisodes: episodes.size, ...Object.fromEntries(Object.entries(groups).map(([state, group]) => {
        const continuation = split ? mean(group.map(({ active, values }) =>
          (values[depthRelease(active, rules, day + 1)] - values[day]) / values[0])) : null;
        return [state, { lots: group.length, wait: split ? continuation > EPS : parentRules[day][name].wait }];
      })) }];
    }));
  }
  return rules;
}

function depthMatrix(plan, direction, depthAt, protocol) {
  const labels = plan.flatMap(({ deposit }, i) => deposit ? [Array.from({ length: MAX_WAIT }, (_, lag) => {
    const day = plan[i + lag];
    if (!day || (lag && day.deposit)) throw new Error("Require five checkpoints before a different deposit");
    return { direction: direction(day), ...depthAt(day) };
  })] : []);
  return releaseMatrix(plan, labels, protocol, MAX_WAIT);
}

function replayDepthStop(trainPlan, tests, direction, depthAt, protocol, reference) {
  if (reference.status !== "trained") return { status: "no_reference_fit" };
  const training = depthMatrix(trainPlan, direction, depthAt, protocol);
  if (training.failure || training.mark !== reference.trainMark || training.lots.length !== reference.trainLots) {
    throw new Error("Depth-conditioned training must match the direction-only training");
  }
  const parent = reference.model.rules;
  const parentByDepth = parent.map((day) => Object.fromEntries(Object.entries(day).map(([state, rule]) =>
    [state, { shallow: rule, deep: rule }])));
  const rules = fitDepthStop(training.lots, parent);
  const fixedDurationFit = fitCashDuration(trainPlan, protocol, training.lots.map(({ active }) => depthRelease(active, rules)));
  const test = (key, plan) => {
    if (!plan[0] || plan[0].date <= training.mark) throw new Error("Depth-conditioned testing must follow the completed training mark");
    const matrix = depthMatrix(plan, direction, depthAt, protocol);
    const expected = reference.evaluations[key];
    if (matrix.failure && matrix.failure.status === expected?.status) return matrix.failure;
    if (matrix.failure || expected?.status !== "priced" || matrix.mark !== expected.mark ||
        matrix.principalCents !== expected.principalCents || matrix.lots.length !== expected.lots) {
      throw new Error("Depth-conditioned replay must match dates, principal and lots");
    }
    const baseline = matrix.lots.map(({ active }) => depthRelease(active, parentByDepth));
    const augmented = matrix.lots.map(({ active }) => depthRelease(active, rules));
    const parentScore = matrix.score(baseline), augmentedScore = matrix.score(augmented);
    if (Math.abs(parentScore.edgeVsEarliestPercent - expected.policies.sequential.edgeVsEarliestPercent) > EPS) {
      throw new Error("Depth-conditioned replay must reproduce the same direction-only score");
    }
    const fixedDuration = compareCashDuration(fixedDurationFit, plan, protocol, augmented, { includeBalanced: true });
    if (fixedDuration.status === "priced" && (fixedDuration.mark !== matrix.mark || fixedDuration.principalCents !== matrix.principalCents ||
        Math.abs(fixedDuration.sequentialEdgeVsEarliestPercent - augmentedScore.edgeVsEarliestPercent) > EPS)) {
      throw new Error("Fixed-duration control must use the same depth rule, funds and valuation date");
    }
    const changes = augmented.flatMap((lag, i) => lag !== baseline[i] ? [i] : []);
    const omissions = changes.map((i) => matrix.score(augmented.map((lag, j) => i === j ? baseline[j] : lag)).edgeVsEarliestPercent);
    return { status: "priced", mark: matrix.mark, principalCents: matrix.principalCents, lots: matrix.lots.length,
      parent: parentScore, augmented: augmentedScore, incrementPoints: augmentedScore.edgeVsEarliestPercent - parentScore.edgeVsEarliestPercent,
      changes: changes.length, worstOmissionVsEarliestPercent: omissions.length ? Math.min(...omissions) : null,
      worstOmissionVsDirectionPoints: omissions.length ? Math.min(...omissions) - parentScore.edgeVsEarliestPercent : null,
      timingPlacebo: depthTimingPlacebo({ plan, lots: matrix.lots, baseline, augmented, protocol }), fixedDuration };
  };
  return { status: "trained", trainMark: training.mark, trainLots: training.lots.length, rules, fixedDurationFit,
    activeSplits: rules.flatMap(Object.values).filter(({ split }) => split).length,
    evaluation: Object.fromEntries(Object.entries(tests).map(([key, plan]) => [key, test(key, plan)])) };
}

module.exports = { depthRelease, fitDepthStop, replayDepthStop };
