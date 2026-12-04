const { profileCeiling } = require("./top-up-release-delay-profile");

const RULES = ["earliest", "1", "2", "3", "4", "5"];
const RATE_CAPS = [0, 0.05, 0.1, 0.25];
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

function probabilityVertices(cap) {
  if (!Number.isFinite(cap) || cap < 0 || cap > 0.5) throw new Error("Miss-rate ceiling must be between zero and one half");
  const stations = cap ? [[0, 0, 0], [cap, 0, 0], [0, cap, 0], [cap, cap, 0], [cap, cap, cap]] : [[0, 0, 0]];
  // For cap <= 1/2 the feasible marginal and joint-probability polytope is a square pyramid.
  return stations.map(([miss15, miss20, both]) => ({ miss15, miss20, both }));
}

function laneProbabilities(stages, { miss15, miss20, both }) {
  if (![miss15, miss20, both].every((x) => Number.isFinite(x) && x >= 0 && x <= 1) ||
      both > Math.min(miss15, miss20) || both < Math.max(0, miss15 + miss20 - 1)) {
    throw new Error("Invalid marginal or joint cutoff-miss probability");
  }
  if (stages.length === 1 && [15, 20].includes(stages[0])) {
    const miss = stages[0] === 15 ? miss15 : miss20;
    return [1 - miss, miss];
  }
  if (stages.length !== 2 || stages[0] !== 15 || stages[1] !== 20) throw new Error("Expected one or two ordered review stages");
  return [1 - miss15 - miss20 + both, miss20 - both, miss15 - both, both];
}

function expectedScenarios(cohort, rounds, cap, basis, restore) {
  if (!Array.isArray(rounds) || !rounds.length) throw new Error("Expected at least one matured review per cohort");
  return probabilityVertices(cap).flatMap((rates) => {
    const expected = rounds.map(({ stages, entries, lanes }) => {
      const probabilities = laneProbabilities(stages, rates);
      if (entries?.length !== stages.length || lanes.length !== probabilities.length ||
          lanes.some(({ units, missedDates, [basis]: values }, i) =>
        !(Number.isFinite(units) && units > 0) || !Array.isArray(missedDates) ||
        missedDates.join() !== entries.filter((_, j) => i & (1 << (entries.length - j - 1))).join() || values?.length !== 2 ||
        values.some((row) => row.earliest !== 0 || RULES.some((key) => !Number.isFinite(row[key]))))) {
        throw new Error("Need priced paired profiles for every cutoff path");
      }
      return { units: sum(lanes.map(({ units }, i) => probabilities[i] * units)),
        stages: [0, 1].map((j) => Object.fromEntries(RULES.map((key) => [
          key, sum(lanes.map((lane, i) => probabilities[i] * lane[basis][j][key]))
        ]))) };
    });
    const units = sum(expected.map(({ units }) => units));
    return [-1, ...(restore ? rounds.map((_, i) => i) : [])].map((skip) => ({
      cohort, rates, restoredRound: rounds[skip]?.episode ?? null,
      normalized: [0, 1].map((stage) => Object.fromEntries(RULES.map((key) => [
        key, sum(expected.map((row, i) => i === skip ? 0 : row.stages[stage][key])) / units
      ])))
    }));
  });
}

function expectationPanels(qqq, southern) {
  const q = qqq?.delayProfileInput, s = southern?.lots?.["4000"]?.delayProfileInput;
  if (!q || !s || qqq?.through !== "2026-11-25" || southern.through !== qqq.through || qqq.split !== "2015-01-01") {
    throw new Error("Use the matched QQQ and Southern delay-profile reports");
  }
  const source = { earlyOpen: q["common/training-open"], earlyClose: q["common/training-close"],
    lateOpen: q["common/holdout-open"], lateClose: q["common/holdout-close"],
    southernAnnounced: s["common/announced"], southernConstant200: s["common/constant200"] };
  const roster = (rows) => JSON.stringify(rows?.map(({ episode, entries, stages, mark }) => [episode, entries, stages, mark]));
  if (roster(source.earlyOpen) !== roster(source.earlyClose) || roster(source.lateOpen) !== roster(source.lateClose) ||
      roster(source.southernAnnounced) !== roster(source.southernConstant200)) throw new Error("Expected matching review rosters");
  return source;
}

function auditExpectedDelayProfiles(qqq, southern) {
  const source = expectationPanels(qqq, southern);
  const weakest = (weights, rows) => Math.min(...rows.map(({ normalized }) =>
    sum(normalized.map((stage, i) => sum(Object.entries(weights[i]).map(([key, share]) => share * stage[key]))))));
  return { scope: "historical_expected_share_ratio_over_bounded_miss_probabilities_not_measured_access_or_forecast",
    through: qqq.through, results: Object.fromEntries(["zeroCost", "tenBps"].map((basis) => [basis,
      Object.fromEntries(RATE_CAPS.map((cap) => [100 * cap, Object.fromEntries([false, true].map((restore) => {
        const groups = Object.fromEntries(Object.entries(source).map(([key, rows]) => [
          key, expectedScenarios(key, rows, cap, basis, restore && !key.startsWith("southern"))
        ]));
        const { earlyOpen, earlyClose, ...future } = groups;
        const fittedEarlier = profileCeiling([...earlyOpen, ...earlyClose], true);
        return [restore ? "restoreOneQqq" : "noRestore", { fittedEarlier,
          fixedOnLater: Object.fromEntries(Object.entries(future).map(([key, rows]) => [key, weakest(fittedEarlier.weights, rows)])),
          hindsightQqq: profileCeiling([...future.lateOpen, ...future.lateClose], true),
          hindsightWithSouthern: profileCeiling(Object.values(future).flat(), true) }];
      }))]))
    ])) };
}

module.exports = { RULES, RATE_CAPS, probabilityVertices, laneProbabilities, expectedScenarios, expectationPanels, auditExpectedDelayProfiles };
