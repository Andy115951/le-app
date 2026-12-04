const { preparePanel, panelScore, choose } = require("./top-up-review-stage-unit-weight");

const BASE = "fixed:0:0", ZERO_SPLIT = "fixed:0:0:0:0", STANDARD = "20000:100", EPS = 1e-8;
const MIN_WALK_ROUNDS = 4, WALK = "walkSelected";
const CAPS = [10000, 20000, 40000], MINIMUMS = [100, 1000, 2000];
const GRID = CAPS.flatMap((cap) => MINIMUMS.map((minimum) => ({ id: `${cap}:${minimum}`, cap, minimum })));
const keyOf = ({ episode, reviewIdentity }) => JSON.stringify([episode, reviewIdentity]);
const ready = ({ status, fillSignalPaths }) => status === "matched" && fillSignalPaths?.length && fillSignalPaths.every(Boolean);

function alignTerms(terms, fixedKeys, adaptiveKeys) {
  const sets = Object.entries(terms).map(([id, rows]) => [id, rows, new Map(rows.map((row) => [keyOf(row), row]))]);
  const anchor = sets[0]?.[2];
  if (!anchor || sets.some(([, rows, map]) => map.size !== rows.length || map.size !== anchor.size ||
    [...anchor.keys()].some((key) => !map.has(key)))) throw new Error("Quota changes cannot move the original review set");
  const matched = [...anchor.keys()].filter((id) => sets.every(([, , rows]) => ready(rows.get(id))));
  const excluded = [...anchor.keys()].filter((id) => !matched.includes(id)).map((id) => ({
    episode: anchor.get(id).episode,
    unavailableIn: sets.filter(([, , rows]) => !ready(rows.get(id))).map(([name]) => name)
  }));
  return { matchedRounds: matched.length, excluded,
    panels: Object.fromEntries(sets.map(([id, , rows]) => [id, matched.map((key) => {
      const base = anchor.get(key), r = rows.get(key);
      if (r.mark !== base.mark || r.entries.some((entry, i) => entry !== base.entries[i]) ||
          ![15, 20].includes(r.stages[0]) || r.lanes.length !== r.laneBaselineUnits?.length ||
          r.lanes.length !== r.fillSignalPaths.length * 2 ||
          r.lanes.length !== base.lanes.length || r.fundedPrincipalCents !== base.fundedPrincipalCents) {
        throw new Error("Quota changes cannot move the mark, baseline principal or cutoff patterns");
      }
      return { ...r, initialStage: r.stages[0],
        lanes: r.lanes.map((values, j) => {
          const current = r.fillSignalPaths[Math.floor(j / 2)];
          if (values[ZERO_SPLIT] !== 0 || current.earliest?.edgePercent !== 0 || current.earliest.unsettledCents) {
            throw new Error("A matched earliest rule must be zero and fully settled");
          }
          return { [BASE]: 0, ...Object.fromEntries(fixedKeys.map((k) => [k, values[k]])),
            ...Object.fromEntries(adaptiveKeys.map((k) => [k, current[k]?.unsettledCents ? null : current[k]?.edgePercent])) };
        }) };
    })])) };
}

const feasible = (panels, keys, stage) => keys.filter((key) => Object.values(panels).every((rows) =>
  rows.every(({ lanes, initialStage }) => stage && stage !== initialStage || lanes.every((row) => Number.isFinite(row[key])))));
const stageKeys = (panels, keys) => [15, 20].map((stage) => feasible(panels, keys, stage));
function fit(panels, keys, routed, restore) {
  const shared = routed ? [BASE] : feasible(panels, keys);
  const routes = routed ? stageKeys(panels, keys) : [shared, shared];
  const prepared = Object.values(panels).map((rows) => preparePanel(rows, "earliestUnits", shared, routes));
  return { counts: routed ? routes.map(({ length }) => length) : shared.length,
    pick: choose(prepared, shared, routed, restore, routes) };
}

function measureFrozen(rows, pick, restore) {
  if (!pick || !rows.length) return null;
  const selected = [pick.rule15, pick.rule20];
  if (stageKeys({ panel: rows }, selected).some((pool, i) => !pool.includes(selected[i]))) {
    return { status: "unsettled_rule" };
  }
  const prepared = preparePanel(rows, "earliestUnits", [BASE], selected.map((id) => [id]));
  return { status: "matched", ...panelScore(prepared, selected, restore) };
}

const distance = (left, right) => Math.abs(CAPS.indexOf(left.cap) - CAPS.indexOf(right.cap)) +
  Math.abs(MINIMUMS.indexOf(left.minimum) - MINIMUMS.indexOf(right.minimum));
const termModes = [["exactTerms", 0], ["adjacentTerms", 1]];
const withinTerms = (cell, radius) => GRID.filter((other) => distance(cell, other) <= radius).map(({ id }) => id);

const ruleAt = (pick, row) => row.initialStage === 15 ? pick.rule15 : pick.rule20;

function attributeFrozenTerms(panels, pick, fillRules) {
  const maps = Object.values(panels).map((rows) => new Map(rows.map((row) => [row.episode, row])));
  if (maps.some((map, i) => map.size !== Object.values(panels)[i].length)) {
    throw new Error("Attribution needs one funded record per drawdown episode");
  }
  const episodes = [...new Set(maps.flatMap((map) => [...map.keys()]))].sort();
  const comparable = new Set(episodes.filter((episode) => {
    const anchor = maps[0].get(episode);
    return anchor && maps.every((map) => {
      const row = map.get(episode);
      return row && row.reviewIdentity === anchor.reviewIdentity && row.fundedPrincipalCents === anchor.fundedPrincipalCents;
    });
  }));
  const stripFx = (id) => {
    const definition = fillRules.get(id);
    return definition?.fxState ? definition.parent : id;
  };
  const priceOnly = { rule15: stripFx(pick.rule15), rule20: stripFx(pick.rule20) };
  const hasPriceControl = priceOnly.rule15 !== pick.rule15 || priceOnly.rule20 !== pick.rule20;
  const rounds = episodes.map((episode) => {
    const evidence = Object.fromEntries(Object.entries(panels).map(([name, rows]) => {
      const row = rows.find((round) => round.episode === episode);
      if (!row) return [name, null];
      const rule = ruleAt(pick, row);
      const oneRound = measureFrozen([row], pick, false);
      const reverted = rows.map((round) => round !== row ? round : { ...round, lanes: round.lanes.map((lane) => ({
        ...lane, [rule]: 0
      })) });
      return [name, { reviewIdentity: row.reviewIdentity, fundedPrincipalCents: row.fundedPrincipalCents,
        original: oneRound, fullWithRoundRestored: measureFrozen(reverted, pick, false) }];
    }));
    return { episode, strictlyMatched: comparable.has(episode), evidence };
  });
  const vsPriceOnly = hasPriceControl ? { fitted: priceOnly, cohorts: Object.fromEntries(Object.entries(panels).map(([name, rows]) => {
    const control = measureFrozen(rows, priceOnly, false);
    if (control?.status !== "matched") return [name, { control, weakestPairedPercentOfEarliest: null }];
    const paired = rows.map((row) => ({ ...row, lanes: row.lanes.map((lane) => ({ [BASE]: 0,
      paired: lane[ruleAt(pick, row)] - lane[ruleAt(priceOnly, row)] })) }));
    return [name, { control, weakestPairedPercentOfEarliest:
      measureFrozen(paired, { rule15: "paired", rule20: "paired" }, false).weakestPercent }];
  })) } : null;
  return { status: comparable.size === episodes.length ? "matched" : "partially_matched", rounds, vsPriceOnly,
    ...(comparable.size !== episodes.length ? { strictlyMatched: { count: comparable.size,
      outcomes: Object.fromEntries(Object.entries(panels).map(([name, rows]) =>
        [name, measureFrozen(rows.filter(({ episode }) => comparable.has(episode)), pick, false)])) } } : {}) };
}

function auditTermRoutes(training, cohorts, keys, fillRules, routed, restore, includeAttribution = true) {
  return Object.fromEntries(termModes.map(([id, radius]) => {
    const cells = Object.fromEntries(GRID.map((cell) => {
      const trainingTerms = withinTerms(cell, radius);
      const trainingPanels = Object.fromEntries(trainingTerms.map((key) => [key, training[key]]));
      const { counts, pick } = fit(trainingPanels, keys, routed, restore);
      const outcomes = Object.fromEntries(Object.entries(cohorts).map(([name, view]) =>
        [name, measureFrozen(view.panels[cell.id], pick, restore)]));
      const values = Object.values(outcomes);
      const complete = values.length > 0 && values.every((outcome) => outcome?.status === "matched");
      const edges = complete ? values.map(({ weakestPercent }) => weakestPercent) : [];
      const status = !complete ? "incomplete" : Math.min(...edges) < -EPS ? "regression" :
        Math.min(...edges) > EPS ? "paired_improvement" : Math.max(...edges) > EPS ? "partial_improvement" : "tie";
      const attribution = includeAttribution && !restore && status === "paired_improvement" ? attributeFrozenTerms(
        Object.fromEntries(Object.entries(cohorts).map(([name, view]) => [name, view.panels[cell.id]])), pick, fillRules) : null;
      return [cell.id, { trainingTerms, feasibleTrainingRules: counts, fitted: pick, outcomes, status,
        ...(attribution ? { attribution } : {}) }];
    }));
    const states = Object.values(cells).map(({ status }) => status);
    const counts = Object.fromEntries(["incomplete", "regression", "paired_improvement", "partial_improvement", "tie"]
      .map((status) => [status, states.filter((value) => value === status).length]));
    return [id, { cells, counts, improvesWithoutRegression: !counts.incomplete && !counts.regression &&
      counts.paired_improvement + counts.partial_improvement > 0 }];
  }));
}

function walkQuotaRoutes(early, cohorts, keys) {
  const longIndex = Object.fromEntries(GRID.map(({ id }) => [id, [...early.panels[id], ...cohorts.ndxCapped.panels[id]]]));
  const samples = { longIndex, ...Object.fromEntries(Object.entries(cohorts).map(([key, value]) => [key, value.panels])) };
  for (const sample of Object.values(samples)) for (const rows of Object.values(sample)) {
    if (new Set(rows.map(({ episode }) => episode)).size !== rows.length ||
        rows.some(({ firstTrigger, mark }) => !firstTrigger || !mark || firstTrigger >= mark)) {
      throw new Error("Quota walk requires unique triggers followed by a settlement mark");
    }
  }
  const select = (cell, radius, routed, restore) => {
    const trainingTerms = withinTerms(cell, radius);
    const cache = new Map();
    return Object.fromEntries(Object.entries(samples).map(([name, panels]) => {
      const folds = panels[cell.id].map((row) => {
        const { episode, firstTrigger, reviewIdentity, mark } = row;
        const stamp = JSON.stringify([episode, firstTrigger]);
        if (!cache.has(stamp)) {
          const prior = Object.fromEntries(trainingTerms.map((id) => [id, longIndex[id].filter((past) =>
            past.episode < episode && past.mark < firstTrigger)]));
          const seen = prior[cell.id];
          cache.set(stamp, { trainingEpisodes: seen.map(({ episode }) => episode),
            latestTrainingMark: seen.map(({ mark }) => mark).sort().at(-1) ?? null,
            pick: seen.length >= MIN_WALK_ROUNDS ? fit(prior, keys, routed, restore).pick : null });
        }
        const { trainingEpisodes, latestTrainingMark, pick } = cache.get(stamp);
        const rule = pick ? ruleAt(pick, row) : BASE;
        const replayed = { ...row, lanes: row.lanes.map((lane) => ({ [BASE]: 0, [WALK]: lane[rule] })) };
        const outcome = measureFrozen([replayed], { rule15: WALK, rule20: WALK }, false);
        return { episode, firstTrigger, reviewIdentity, mark, trainingEpisodes, latestTrainingMark, rule, outcome, replayed };
      });
      const selected = { rule15: WALK, rule20: WALK };
      const rows = folds.map(({ replayed }) => replayed);
      const signs = folds.reduce((counts, { outcome }) => {
        if (outcome?.status !== "matched") counts.unsettled++;
        else if (outcome.weakestPercent > EPS) counts.win++;
        else if (outcome.weakestPercent < -EPS) counts.loss++;
        else counts.tie++;
        return counts;
      }, { win: 0, loss: 0, tie: 0, unsettled: 0 });
      return [name, { rounds: rows.length, delayedSelections: folds.filter(({ rule }) => rule !== BASE).length, signs,
        noRestore: measureFrozen(rows, selected, false), oneRoundRestored: measureFrozen(rows, selected, true),
        folds: folds.map(({ replayed, ...fold }) => fold) }];
    }));
  };
  return { scope: "historical_expanding_calibration_at_first_review_not_prospective",
    minimumTrainingRounds: MIN_WALK_ROUNDS,
    fits: Object.fromEntries([false, true].map((restore) => [restore ? "guardedFit" : "unguardedFit",
      Object.fromEntries([false, true].map((routed) => [routed ? "byFirstStage" : "shared",
        Object.fromEntries(termModes.map(([name, radius]) => [name,
          Object.fromEntries(GRID.map((cell) => [cell.id, select(cell, radius, routed, restore)]))]))]))])) };
}

function expandedQuotaTraining(rows, start, cut, activeEpisode) {
  return Object.fromEntries([["earlierStart", true, false], ["terminalReview", false, true], ["both", true, true]]
    .map(([id, extend, keepTerminal]) => [id, Object.fromEntries(Object.entries(rows).map(([term, cases]) =>
      [term, cases.filter((row) => {
        if (!extend && row.from < start) return false;
        if (row.status === "matched" && !(row.mark < cut)) return false;
        if (row.episode !== activeEpisode) return true;
        // The deepest review exhausts the episode's remaining triggers even without a price recovery.
        return keepTerminal && row.stages.at(-1) === 20 && row.status === "matched" && row.mark < cut;
      })]))]));
}

function auditQuotaGrid(early, holdouts, splitMenu, fillMenu, expanded = null, includeWalk = false) {
  const fixedKeys = splitMenu.slice(1).map(({ id }) => id);
  const adaptiveKeys = fillMenu.slice(1).map(({ id }) => id);
  const keys = [BASE, ...fixedKeys, ...adaptiveKeys];
  const fillRules = new Map(fillMenu.map((rule) => [rule.id, rule]));
  if (splitMenu[0]?.id !== ZERO_SPLIT || fillMenu[0]?.id !== "earliest" || new Set(keys).size !== keys.length) {
    throw new Error("Quota grid requires the matched earliest and unique rule definitions");
  }
  const training = alignTerms(early, fixedKeys, adaptiveKeys);
  const cohorts = Object.fromEntries(Object.entries(holdouts).map(([name, terms]) => [name, alignTerms(terms, fixedKeys, adaptiveKeys)]));
  const laterPanels = Object.fromEntries(Object.entries(cohorts).flatMap(([name, view]) =>
    Object.entries(view.panels).map(([id, rows]) => [`${name}/${id}`, rows])));
  const historicKeys = feasible(laterPanels, keys);
  const compareTraining = { standard: { [STANDARD]: training.panels[STANDARD] }, acrossGrid: training.panels };
  const variants = expanded && Object.fromEntries(Object.entries(expanded).map(([id, terms]) => {
    const aligned = alignTerms(terms, fixedKeys, adaptiveKeys);
    const original = new Map(training.panels[STANDARD].map((row) => [keyOf(row), row]));
    const larger = new Map(aligned.panels[STANDARD].map((row) => [keyOf(row), row]));
    const reprices = Object.entries(training.panels).some(([term, rows]) => {
      const replacements = new Map(aligned.panels[term].map((row) => [keyOf(row), row]));
      return rows.some((row) => {
        const replacement = replacements.get(keyOf(row));
        return !replacement || replacement.mark !== row.mark ||
          replacement.fundedPrincipalCents !== row.fundedPrincipalCents ||
          replacement.lanes.length !== row.lanes.length ||
          row.lanes.some((lane, i) => row.laneBaselineUnits[i] !== replacement.laneBaselineUnits[i] ||
            keys.some((key) => lane[key] !== replacement.lanes[i][key]));
      });
    });
    if (reprices) {
      throw new Error("A wider training vintage cannot remove or reprice the original rounds");
    }
    return [id, { training: aligned, added: [...larger].filter(([key]) => !original.has(key)).map(([, row]) => row.episode) }];
  }));
  return { scope: "deterministic_total_unit_rules_across_matched_hypothetical_caps_and_minimum_orders",
    grid: GRID, candidates: keys.length, feasibleInAllHoldouts: historicKeys.length,
    matched: { training: { rounds: training.matchedRounds, excluded: training.excluded },
      ...Object.fromEntries(Object.entries(cohorts).map(([id, view]) => [id, { rounds: view.matchedRounds, excluded: view.excluded }])) },
    ...(includeWalk ? { walkForward: walkQuotaRoutes(variants.both.training, cohorts, keys) } : {}),
    ...(variants ? { expandedTraining: Object.fromEntries(Object.entries(variants).map(([id, { training: view, added }]) => [id, {
      trainingRounds: view.matchedRounds, added, excluded: view.excluded,
      stress: Object.fromEntries([false, true].map((restore) => [restore ? "oneRoundRestored" : "noRestore",
        Object.fromEntries([false, true].map((routed) => [routed ? "byFirstStage" : "shared",
          auditTermRoutes(view.panels, cohorts, keys, fillRules, routed, restore, false)]))]))
    }])) } : {}),
    stress: Object.fromEntries([false, true].map((restore) => [restore ? "oneRoundRestored" : "noRestore",
      Object.fromEntries([false, true].map((routed) => {
        const frozen = Object.fromEntries(Object.entries(compareTraining).map(([name, panel]) => {
          if (!panel[STANDARD]) throw new Error("Quota grid needs the original standard case");
          const { counts, pick } = fit(panel, keys, routed, restore);
          const outcomes = Object.fromEntries(Object.entries(laterPanels).map(([id, rows]) =>
            [id, measureFrozen(rows, pick, restore)]));
          return [name, { feasibleTrainingRules: counts, fitted: pick, outcomes }];
        }));
        return [routed ? "byFirstStage" : "shared", { frozen,
          hindsightAll: fit(laterPanels, keys, routed, restore).pick,
          hindsightByTerms: Object.fromEntries(GRID.map(({ id }) => {
            const pickPanels = Object.fromEntries(Object.entries(laterPanels).filter(([name]) => name.endsWith(`/${id}`)));
            const { counts, pick } = fit(pickPanels, keys, routed, restore);
            return [id, { feasibleRules: counts, fitted: pick }];
          })),
          frozenTermRoutes: auditTermRoutes(training.panels, cohorts, keys, fillRules, routed, restore) }];
      }))])) };
}

module.exports = { GRID, auditQuotaGrid, alignTerms, expandedQuotaTraining, walkQuotaRoutes, fit, measureFrozen };
