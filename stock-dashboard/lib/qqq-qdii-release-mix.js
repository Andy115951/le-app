const { isDate } = require("./drawdown-vxn-study");
const { solveConvexCeiling } = require("./top-up-joint-convex");
const { DELAY_HORIZONS } = require("./top-up-review-stage-delay-horizon");
const { ADAPTIVE_RELEASES } = require("./top-up-review-stage-adaptive-release");

const RULES = ["earliest", ...DELAY_HORIZONS.map((days) => `wait:${days}`), ...ADAPTIVE_RELEASES];
const EPS = 1e-8;
const sum = (xs) => xs.reduce((total, n) => total + n, 0);

function sharedReleaseScenarios(cohort, rounds, { missBudget, restore }) {
  if (!Array.isArray(rounds) || !rounds.length || rounds.length > 12 ||
      new Set(rounds.map(({ episode }) => episode)).size !== rounds.length || ![0, 1].includes(missBudget)) {
    throw new Error("Use distinct matured review rounds and at most one cutoff miss");
  }
  const paths = rounds.map(({ episode, entries, mark, lanes, laneBaselineUnits }) => {
    if (!isDate(episode) || ![1, 2].includes(entries?.length) || !isDate(mark) ||
        entries.some((date, i) => !isDate(date) || date >= mark || i && date <= entries[i - 1]) ||
        lanes?.length !== 2 ** entries.length || laneBaselineUnits?.length !== lanes.length ||
        laneBaselineUnits.some((n) => !Number.isFinite(n) || n <= 0)) {
      throw new Error("Invalid same-principal review lanes or marks");
    }
    return lanes.map((edges, i) => ({ edges, units: laneBaselineUnits[i], episode,
      misses: entries.filter((_, j) => i & (1 << (entries.length - j - 1))) }));
  });
  const results = [];
  const visit = (chosen, remaining) => {
    if (chosen.length < paths.length) {
      for (const path of paths[chosen.length]) {
        if (path.misses.length <= remaining) visit([...chosen, path], remaining - path.misses.length);
      }
      return;
    }
    const units = sum(chosen.map((lane) => lane.units));
    for (const removed of [-1, ...(restore ? chosen.map((_, i) => i) : [])]) {
      const edges = { earliest: 0 };
      for (const rule of RULES.slice(1)) {
        edges[rule] = chosen.every((lane, i) => i === removed || Number.isFinite(lane.edges?.[rule]))
          ? sum(chosen.map((lane, i) => i === removed ? 0 : lane.edges[rule] * lane.units)) / units : null;
      }
      results.push({ cohort, missedDates: chosen.flatMap((lane) => lane.misses),
        restoredEpisode: chosen[removed]?.episode ?? null, edges });
    }
  };
  visit([], missBudget);
  return results;
}

function evaluate(weights, scenarios) {
  const active = Object.entries(weights).filter(([, weight]) => weight > 0);
  const payoff = scenarios.map(({ edges }) => active.every(([key]) => Number.isFinite(edges[key]))
    ? sum(active.map(([key, weight]) => weight * edges[key])) : null);
  if (payoff.includes(null)) return { status: "unmatched_principal_in_holdout" };
  return { status: "matched", weakestPercent: Math.min(...payoff) };
}

function ceiling(scenarios) {
  const keys = RULES.filter((key) => scenarios.every(({ edges }) => Number.isFinite(edges[key])));
  if (keys.length === 1) return { weights: { earliest: 1 }, achievedPercent: 0, upperPercent: 0,
    excludedRules: RULES.slice(1), constraints: scenarios.length, dual: [] };
  const columns = Object.fromEntries(keys.map((key) => [key, scenarios.map(({ edges }) => edges[key])]));
  const { weights, achievedPercent, upperPercent, scenarioWeights } = solveConvexCeiling(columns);
  const waiting = keys.filter((key) => key !== "earliest");
  // A common upward shift makes every nonzero waiting column positive, forcing full allocation.
  const offset = 1 + Math.max(0, ...waiting.flatMap((key) => columns[key].map((edge) => -edge)));
  const shifted = solveConvexCeiling({ earliest: columns.earliest,
    ...Object.fromEntries(waiting.map((key) => [key, columns[key].map((edge) => edge + offset)])) });
  if ((shifted.weights.earliest ?? 0) > EPS) throw new Error("Waiting-only certificate did not use all available weight");
  const signature = (probabilities) => scenarios.flatMap(({ cohort, missedDates, restoredEpisode }, i) =>
    probabilities[i] > 0 ? [{ cohort, missedDates, restoredEpisode, weight: probabilities[i] }] : []);
  const waitingOnly = { achievedPercent: shifted.achievedPercent - offset, upperPercent: shifted.upperPercent - offset,
    weights: shifted.weights, dual: signature(shifted.scenarioWeights) };
  const dual = signature(scenarioWeights);
  const upperByRule = Object.fromEntries(keys.map((key) => [key, sum(columns[key].map((x, i) => x * scenarioWeights[i]))]));
  return { weights, achievedPercent, upperPercent, waitingOnly, excludedRules: RULES.filter((key) => !keys.includes(key)),
    constraints: scenarios.length, dual, upperByRule,
    everyNonzeroWaitStrictlyWorseByCertificate: keys.length === RULES.length &&
      waitingOnly.upperPercent < -EPS };
}

function auditQqqQdiiReleaseMix(qqq, southern) {
  const m = qqq?.mixtureInput, s = southern?.lots?.["4000"]?.mixtureInput;
  if (qqq?.through !== "2026-11-25" || southern?.through !== qqq.through || qqq?.split !== "2015-01-01" ||
      !m || !s || typeof m !== "object" || typeof s !== "object") {
    throw new Error("Provide both fixed historical reports emitted with --emit-mixture-input");
  }
  const panels = { trainingOpen: m["common/training-open"], trainingClose: m["common/training-close"],
    holdoutOpen: m["common/holdout-open"], holdoutClose: m["common/holdout-close"],
    southernAnnounced: s["common/announced"], southernConstant200: s["common/constant200"] };
  const roster = (rows) => JSON.stringify(rows?.map(({ episode, entries, mark }) => [episode, entries, mark]));
  if (roster(panels.trainingOpen) !== roster(panels.trainingClose) || roster(panels.holdoutOpen) !== roster(panels.holdoutClose)) {
    throw new Error("Open and close inputs must use the same review roster");
  }
  const designs = { timely: { missBudget: 0, restore: false }, oneMiss: { missBudget: 1, restore: false },
    oneMissAndOneRestored: { missBudget: 1, restore: true } };
  return { scope: "historical_maximin_over_fixed_rule_lotteries_not_actual_order_splits_or_forecast",
    through: qqq.through, rules: RULES, roundsByCohort: Object.fromEntries(Object.entries(panels).map(([key, rows]) => [key, rows?.length])),
    designs: Object.fromEntries(Object.entries(designs).map(([key, settings]) => {
      const lanes = Object.fromEntries(Object.entries(panels).map(([name, rows]) => [name, sharedReleaseScenarios(name, rows, settings)]));
      const training = [...lanes.trainingOpen, ...lanes.trainingClose];
      const qqqHoldout = [...lanes.holdoutOpen, ...lanes.holdoutClose];
      const combined = [...qqqHoldout, ...lanes.southernAnnounced, ...lanes.southernConstant200];
      const early = ceiling(training);
      return [key, { fitEarlier: early,
        earlierMixOnHoldout: Object.fromEntries(Object.entries(lanes).filter(([name]) => !name.startsWith("training"))
          .map(([name, scenarios]) => [name, evaluate(early.weights, scenarios)])),
        hindsightQqqHoldoutOnly: ceiling(qqqHoldout), hindsightIncludingSouthern: ceiling(combined) }];
    })) };
}

module.exports = { sharedReleaseScenarios, auditQqqQdiiReleaseMix };
