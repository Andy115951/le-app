const { stageFillWindows } = require("./top-up-review-stage-fill-signal");
const { solveBudgetConvex } = require("./top-up-access-convex");
const { solveConvexCeiling } = require("./top-up-joint-convex");
const { isDate } = require("./drawdown-vxn-study");

const DELAYS = [1, 2, 3, 4, 5];
const RULES = ["earliest", ...DELAYS.map(String)];
const STAGES = [15, 20];
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

function delayProfileInput(panels, lot, protocol, valueMark = ({ nav }) => nav) {
  return Object.fromEntries(Object.entries(panels).map(([cohort, { rows, cases }]) => {
    const indices = new Map(rows.map(({ date }, i) => [date, i]));
    const rounds = cases.filter(({ status }) => status === "matched").map(({ episode, entries, stages, mark }) => {
      const reviews = entries.map((date, i) => ({ index: indices.get(date), level: stages[i] }));
      const lanes = stageFillWindows(rows, reviews, indices.get(mark), lot, protocol).map((window) => {
        if (!window) throw new Error("Calendar profile requires fully settled earliest orders");
        const { span, receiptIndices, baseline } = window;
        const arrivals = receiptIndices.map((index, i) => ({ index, stage: stages[i], missed: span[index].date !== entries[i] }));
        const possibleArrivalDays = span.map((_, i) => arrivals.filter(({ index, missed }) =>
          i >= index && i <= index + (missed ? 0 : DELAYS.at(-1))).length * lot);
        if (arrivals.some(({ index, missed }) => !span[index + (missed ? 0 : DELAYS.at(-1))]) ||
            span.some((row, i) => possibleArrivalDays[i] && (!(row.headroom >= possibleArrivalDays[i]) || !Number.isFinite(row.nav) || row.nav <= 0)) ||
          baseline.some((cents, i) => cents !== arrivals.filter(({ index }) => index === i).length * lot)) {
          throw new Error("A queue or late horizon can bind: do not apply the linear profile ceiling");
        }
        const prices = span.map((row, i) => possibleArrivalDays[i] ? valueMark(row) : null);
        if (prices.some((value, i) => possibleArrivalDays[i] && !(Number.isFinite(value) && value > 0))) {
          throw new Error("Invalid valuation for a possible release day");
        }
        const units = sum(arrivals.map(({ index }) => lot / prices[index]));
        const stagePayoffs = (premium) => STAGES.map((stage) => Object.fromEntries([
          ["earliest", 0], ...DELAYS.map((delay) => [String(delay), sum(arrivals.filter((a) => a.stage === stage && !a.missed)
            .map(({ index }) => 100 * lot * (1 / prices[index + delay] / (1 + premium / 10000) - 1 / prices[index])))])
        ]));
        return { units, missedDates: arrivals.flatMap(({ missed }, i) => missed ? [entries[i]] : []),
          zeroCost: stagePayoffs(0), tenBps: stagePayoffs(10) };
      });
      return { episode, entries, stages, mark, lanes };
    });
    return [cohort, rounds];
  }));
}

function profileScenarios(cohort, rounds, { maxMisses, restore, basis }) {
  if (!Array.isArray(rounds) || !rounds.length || rounds.length > 12 ||
      new Set(rounds.map(({ episode }) => episode)).size !== rounds.length ||
      rounds.some(({ episode, lanes, entries, mark }) => !isDate(episode) || !isDate(mark) ||
        ![1, 2].includes(entries?.length) || lanes?.length !== 2 ** entries.length ||
        entries.some((date, i) => !isDate(date) || date >= mark || i && date <= entries[i - 1]) ||
        lanes.some(({ units, missedDates, [basis]: values }, i) => !(Number.isFinite(units) && units > 0) ||
          !Array.isArray(missedDates) || missedDates.join() !== entries.filter((_, j) => i & (1 << (entries.length - j - 1))).join() ||
          values?.length !== 2 ||
          values.some((row) => row.earliest !== 0 || RULES.some((key) => !Number.isFinite(row[key])))))) {
    throw new Error("Need matched profiles for all release days and cutoffs");
  }
  const results = [];
  const visit = (chosen, left) => {
    if (chosen.length !== rounds.length) {
      for (const lane of rounds[chosen.length].lanes) {
        if (lane.missedDates.length <= left) visit([...chosen, lane], left - lane.missedDates.length);
      }
      return;
    }
    const units = sum(chosen.map((lane) => lane.units));
    for (const skip of [-1, ...(restore ? chosen.map((_, i) => i) : [])]) {
      results.push({ cohort, missedDates: chosen.flatMap((lane) => lane.missedDates), restoredRound: rounds[skip]?.episode ?? null,
        normalized: STAGES.map((_, stage) => Object.fromEntries(RULES.map((key) => [
          key, sum(chosen.map((lane, i) => i === skip ? 0 : lane[basis][stage][key])) / units
        ]))) });
    }
  };
  visit([], maxMisses);
  return results;
}

function profileCeiling(rows, stageSpecific) {
  const paired = rows.map(({ normalized }) => normalized);
  const fit = stageSpecific ? solveBudgetConvex(RULES, paired, paired[0]?.length) : solveConvexCeiling(Object.fromEntries(RULES.map((key) => [
    key, paired.map((pair) => sum(pair.map((stage) => stage[key])))
  ])));
  return { weights: stageSpecific ? fit.weights : [fit.weights, fit.weights],
    achievedPercent: fit.achievedPercent, upperPercent: fit.upperPercent, constraints: rows.length,
    certificate: rows.flatMap(({ normalized, ...scenario }, i) =>
      fit.scenarioWeights[i] > 0 ? [{ ...scenario, weight: fit.scenarioWeights[i] }] : []) };
}

function auditReleaseDelayProfiles(qqq, southern) {
  const q = qqq?.delayProfileInput, s = southern?.lots?.["4000"]?.delayProfileInput;
  if (!q || !s || qqq?.through !== "2026-11-25" || southern.through !== qqq.through || qqq.split !== "2015-01-01") {
    throw new Error("Provide the two delay-profile source reports for the same fixed historical interval");
  }
  const panels = { trainingOpen: q["common/training-open"], trainingClose: q["common/training-close"],
    laterOpen: q["common/holdout-open"], laterClose: q["common/holdout-close"],
    southernAnnounced: s["common/announced"], southernConstant200: s["common/constant200"] };
  const identical = (a, b) => {
    const dates = (rows) => JSON.stringify(rows?.map(({ episode, entries, mark }) => [episode, entries, mark]));
    return dates(a) === dates(b);
  };
  if (!identical(panels.trainingOpen, panels.trainingClose) || !identical(panels.laterOpen, panels.laterClose) ||
      !identical(panels.southernAnnounced, panels.southernConstant200)) throw new Error("Paired profiles must use the same review roster");
  const costs = ["zeroCost", "tenBps"];
  const designs = { timely: { maxMisses: 0, restore: false }, oneMiss: { maxMisses: 1, restore: false },
    oneMissAndRestore: { maxMisses: 1, restore: true } };
  const weakest = (weights, rows) => Math.min(...rows.map(({ normalized }) => sum(normalized.map((stage, i) =>
    sum(Object.entries(weights[i]).map(([key, weight]) => weight * stage[key]))))));
  const summarize = (lanes, timelySouthern, stageSpecific) => {
    const fit = profileCeiling([...lanes.trainingOpen, ...lanes.trainingClose], stageSpecific);
    const later = [...lanes.laterOpen, ...lanes.laterClose];
    const joint = [...later, ...lanes.southernAnnounced, ...lanes.southernConstant200];
    return { fittedEarlier: fit, fixedOnLater: Object.fromEntries(Object.entries(lanes)
      .filter(([name]) => !name.startsWith("training")).map(([name, rows]) => [name, weakest(fit.weights, rows)])),
      hindsightQqqOnly: profileCeiling(later, stageSpecific), hindsightIncludingSouthern: profileCeiling(joint, stageSpecific),
      hindsightWithSouthernAlwaysTimely: profileCeiling([...later, ...timelySouthern], stageSpecific) };
  };
  return { scope: "historical_calendar_split_ceiling_nonbinding_capacity_continuous_relaxation",
    rules: ["earliest", ...DELAYS], stages: STAGES,
    results: Object.fromEntries(costs.map((basis) => [basis, Object.fromEntries(Object.entries(designs).map(([name, cfg]) => {
      const lanes = Object.fromEntries(Object.entries(panels).map(([id, rows]) => [id, profileScenarios(id, rows, { ...cfg, basis })]));
      const timelySouthern = ["southernAnnounced", "southernConstant200"].flatMap((id) =>
        profileScenarios(id, panels[id], { ...designs.timely, basis }));
      return [name, { sharedProfile: summarize(lanes, timelySouthern, false), stageProfiles: summarize(lanes, timelySouthern, true) }];
    }))])) };
}

module.exports = { delayProfileInput, profileScenarios, profileCeiling, auditReleaseDelayProfiles };
