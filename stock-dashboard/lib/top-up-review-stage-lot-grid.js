const { alignTerms, fit, measureFrozen } = require("./top-up-review-stage-quota-grid");

const CAP = 20000;
const LOTS = [4000, 10000, 15000, 20000, 30000, 40000, 60000, 80000];
const LOT_GRID = LOTS.flatMap((lot) => [100, 2000].map((minimum) => ({ id: `${lot}:${minimum}`, lot, minimum })));
const BASE = "fixed:0:0", EPS = 1e-8;
const LOCKED = ["all:rise2:50:usdUp:21", "all:rise2:50"];
const keyOf = ({ episode, reviewIdentity }) => JSON.stringify([episode, reviewIdentity]);
const sharedPick = (id) => ({ rule15: id, rule20: id });

function alignSizes(terms, fixedKeys, adaptiveKeys, grid) {
  const native = grid.map(({ id, lot }) => {
    const { panels, excluded } = alignTerms({ [id]: terms[id] }, fixedKeys, adaptiveKeys);
    const map = new Map(panels[id].map((row) => [keyOf(row), row]));
    const allKeys = new Set(terms[id].map(keyOf));
    if (panels[id].some(({ fundedPrincipalCents, stages }) => fundedPrincipalCents !== lot * stages.length)) {
      throw new Error("Each lot-grid cell must preserve its funded principal");
    }
    return { id, map, allKeys, excluded };
  });
  const original = native[0];
  if (native.some(({ allKeys }) => allKeys.size !== original.allKeys.size || [...allKeys].some((key) => !original.allKeys.has(key)))) {
    throw new Error("A lot-size change must not change the review set");
  }
  const common = [...original.map.keys()].filter((key) => native.every(({ map }) => map.has(key)));
  return { matchedRounds: common.length, excluded: Object.fromEntries(native.map(({ id, excluded }) => [id, excluded])),
    panels: Object.fromEntries(native.map(({ id, map }) => [id, common.map((key) => {
      const row = map.get(key), anchor = original.map.get(key);
      if (row.mark !== anchor.mark || row.lanes.length !== anchor.lanes.length ||
        row.entries.some((date, i) => date !== anchor.entries[i])) {
        throw new Error("A lot-size change must not change the evaluation dates or cutoff patterns");
      }
      return row;
    })])) };
}

function auditLotGrid(early, holdouts, splitMenu, fillMenu, grid = LOT_GRID, locked = LOCKED) {
  const fixed = splitMenu.slice(1).map(({ id }) => id);
  const adaptive = fillMenu.slice(1).map(({ id }) => id);
  const keys = [BASE, ...fixed, ...adaptive];
  if (splitMenu[0]?.id !== "fixed:0:0:0:0" || fillMenu[0]?.id !== "earliest" || locked.some((key) => !keys.includes(key))) {
    throw new Error("Missing baseline or locked lot-grid comparisons");
  }
  const training = alignSizes(early, fixed, adaptive, grid);
  const later = Object.fromEntries(Object.entries(holdouts).map(([name, rows]) => [name, alignSizes(rows, fixed, adaptive, grid)]));
  const evaluate = (id, pick) => Object.fromEntries(Object.entries(later).map(([name, view]) => [name, {
    normal: measureFrozen(view.panels[id], pick, false), oneRoundRestored: measureFrozen(view.panels[id], pick, true)
  }]));
  const summarize = (cases, stress) => Object.values(cases).reduce((count, cell) => {
    const paired = Object.values(cell).map((outcome) => outcome[stress]);
    if (!paired.length || paired.some((row) => row?.status !== "matched")) count.incomplete++;
    else if (paired.some(({ weakestPercent }) => weakestPercent < -EPS)) count.regression++;
    else if (paired.every(({ weakestPercent }) => weakestPercent > EPS)) count.bothPositive++;
    else if (paired.some(({ weakestPercent }) => weakestPercent > EPS)) count.partial++;
    else count.tie++;
    return count;
  }, { bothPositive: 0, partial: 0, tie: 0, regression: 0, incomplete: 0 });
  const outputs = (cases) => ({ cases, normal: summarize(cases, "normal"), oneRoundRestored: summarize(cases, "oneRoundRestored") });
  return { scope: "fixed_daily_cap_lot_size_sensitivity_known_terms_not_live_limits", capCents: CAP, candidates: keys.length, grid,
    matched: Object.fromEntries(Object.entries({ training, ...later }).map(([name, { matchedRounds, excluded }]) =>
      [name, { matchedRounds, excluded }])),
    locked: Object.fromEntries(locked.map((rule) => [rule, outputs(Object.fromEntries(grid.map(({ id }) =>
      [id, evaluate(id, sharedPick(rule))])))])),
    fits: Object.fromEntries([false, true].map((restore) => [restore ? "guarded" : "unguarded",
      Object.fromEntries([false, true].map((routed) => {
        const all = fit(training.panels, keys, routed, restore);
        const bySize = Object.fromEntries(grid.map(({ id }) => [id, fit({ [id]: training.panels[id] }, keys, routed, restore)]));
        return [routed ? "byFirstStage" : "shared", {
          acrossSizes: { ...all, ...outputs(Object.fromEntries(grid.map(({ id }) => [id, evaluate(id, all.pick)]))) },
          exactSize: { fitted: bySize, ...outputs(Object.fromEntries(grid.map(({ id }) => [id, evaluate(id, bySize[id].pick)]))) }
        }];
      }))]))
  };
}

module.exports = { CAP, LOT_GRID, LOCKED, auditLotGrid };
