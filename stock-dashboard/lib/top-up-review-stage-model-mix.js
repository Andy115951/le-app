const { auditStageMix } = require("./top-up-review-stage-mix");
const { auditRoutedMix } = require("./top-up-review-stage-routed-mix");
const { auditTerminalFrontier } = require("./top-up-review-stage-terminal-frontier");
const { walkTerminalFrontier } = require("./top-up-review-stage-terminal-walk");
const { auditStageAnalogs } = require("./top-up-review-stage-analogs");
const { auditCombinedSearchLuck } = require("./top-up-review-stage-search-luck");
const { auditUnitWeights } = require("./top-up-review-stage-unit-weight");
const { auditUnitFriction } = require("./top-up-review-stage-unit-friction");

const BASE = "fixed:0:0", ZERO_SPLIT = "fixed:0:0:0:0", EPS = 1e-8;

function auditStageModelMix(training, holdouts, splitMenu, fillMenu, includeRouting = false,
  includeTerminalFrontier = false, includeTerminalWalk = false, analogTraining = null, includeSearchLuck = false,
  includeUnitWeights = false, includeUnitFriction = false) {
  if (splitMenu[0]?.id !== ZERO_SPLIT || fillMenu[0]?.id !== "earliest") {
    throw new Error("Combined rule menu must preserve the earliest route");
  }
  const fixedKeys = [BASE, ...splitMenu.slice(1).map(({ id }) => id)];
  const adaptiveKeys = fillMenu.slice(1).map(({ id }) => id);
  const panels = Object.entries({ calibration: training, ...holdouts });
  const isMatched = (round) => round.status === "matched" && round.fillSignalPaths?.length && round.fillSignalPaths.every(Boolean);
  const usable = panels.flatMap(([, rows]) => rows.filter(isMatched));
  const dropped = adaptiveKeys.filter((id) => usable.some(({ fillSignalPaths }) =>
    fillSignalPaths.some((path) => path[id]?.unsettledCents)));
  const active = adaptiveKeys.filter((id) => !dropped.includes(id));
  const toLanes = (round, adaptive) => {
    const { lanes, fillSignalPaths } = round;
    // Fixed-stage rules score old and refreshed snapshots for each access pattern.
    // Daily rules refresh on their actionable dates, so their same-path result belongs in both lanes.
    if (lanes.length !== fillSignalPaths.length * 2) throw new Error("Combined rule menu has incompatible cutoff lanes");
    return { status: "matched", episode: round.episode, initialStage: round.stages?.[0],
      laneBaselineUnits: round.laneBaselineUnits, fundedPrincipalCents: round.fundedPrincipalCents,
      ...(round.costLanes ? { costLanes: round.costLanes.map((costs, i) => {
        const keyed = { ...costs, [BASE]: costs[ZERO_SPLIT] };
        delete keyed[ZERO_SPLIT];
        for (const id of adaptive) keyed[id] = fillSignalPaths[Math.floor(i / 2)][id].cost;
        return keyed;
      }) } : {}),
      firstTrigger: round.firstTrigger, mark: round.mark, reviewIdentity: round.reviewIdentity, lanes: lanes.map((values, i) => {
      const daily = fillSignalPaths[Math.floor(i / 2)];
      if (values[ZERO_SPLIT] !== 0 || daily.earliest?.edgePercent !== 0) throw new Error("Mismatched earliest route");
      const keyed = { ...values, [BASE]: 0 };
      delete keyed[ZERO_SPLIT];
      for (const id of adaptive) {
        if (Object.hasOwn(keyed, id) || !Number.isFinite(daily[id]?.edgePercent)) {
          throw new Error("Adaptive menu must have unique, fully settled edges");
        }
        keyed[id] = daily[id].edgePercent;
      }
      return keyed;
    }) };
  };
  const matched = Object.fromEntries(panels.map(([name, rows]) => [name, rows.filter(isMatched).map((row) => toLanes(row, active))]));
  const { calibration, ...later } = matched;
  const fixed = auditStageMix(calibration, later, fixedKeys, { reducedTable: true });
  const keys = [...fixedKeys, ...active];
  const combined = auditStageMix(calibration, later, keys, { reducedTable: true });
  const routed = includeRouting && auditRoutedMix(calibration, later, keys);
  const analogs = analogTraining && (() => {
    const analogRows = Object.values(analogTraining).flat().filter(isMatched);
    const analogActive = active.filter((id) => !analogRows.some(({ fillSignalPaths }) =>
      fillSignalPaths.some((path) => path[id]?.unsettledCents)));
    const paired = Object.fromEntries(Object.entries(analogTraining).map(([name, rows]) =>
      [name, rows.filter(isMatched).map((row) => toLanes(row, analogActive))]));
    return { ...auditStageAnalogs(calibration, paired, later, [...fixedKeys, ...analogActive], training.map(({ episode }) => episode)),
      excludedAnalogRules: active.filter((id) => !analogActive.includes(id)),
      unsettledAnalogRounds: Object.fromEntries(Object.entries(analogTraining).map(([name, rows]) => [name, rows.length - paired[name].length])) };
  })();
  for (const stress of ["noSkip", "oneRoundRestored"]) for (const variant of ["fitted", "pooledHindsight", "withoutSingleRoundSouth"]) {
    const a = fixed[stress][variant], b = combined[stress][variant];
    if (a && (!b || b.upperPercent < a.upperPercent - EPS)) throw new Error("Adding candidate rules cannot lower a verified bound");
    if (routed && b && (!routed[stress][variant] || routed[stress][variant].upperPercent < b.upperPercent - EPS)) {
      throw new Error("Observable-stage routing must include the shared-rule solution");
    }
  }
  return { scope: "fixed_and_daily_whole_rule_probability_mix_not_concurrent_order_split",
    fixedCandidates: fixedKeys.length, adaptiveCandidates: active.length, excludedAdaptiveRules: dropped,
    matchedRounds: Object.fromEntries(panels.map(([name, rows]) => [name, { rounds: matched[name].length,
      excludedEpisodes: rows.filter((row) => !isMatched(row)).map(({ episode }) => episode) }])),
    fixed, combined, ...(includeRouting ? { routed } : {}),
    ...(includeTerminalFrontier ? { terminalFrontier: auditTerminalFrontier(calibration, later, keys) } : {}),
    ...(includeTerminalWalk ? { terminalWalk: walkTerminalFrontier(calibration, later, keys) } : {}),
    ...(analogTraining ? { analogs } : {}),
    ...(includeSearchLuck ? { searchLuck: auditCombinedSearchLuck(calibration, later, keys) } : {}),
    ...(includeUnitWeights ? { unitWeights: auditUnitWeights(calibration, later, keys) } : {}),
    ...(includeUnitFriction ? { unitFriction: auditUnitFriction(calibration, later, keys) } : {}) };
}

module.exports = { auditStageModelMix };
