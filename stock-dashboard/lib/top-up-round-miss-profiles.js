const { RULES, RATE_CAPS, expectedScenarios, laneProbabilities, expectationPanels } = require("./top-up-expected-delay-profile");
const { profileCeiling } = require("./top-up-release-delay-profile");
const { assertFundReviewEpisodes } = require("./qdii-review-delay-profiles");

const EPS = 1e-10, FIT_TOL = 1e-7;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const dot = (weights, rows) => sum(weights.map((weight, stage) =>
  sum(Object.entries(weight).map(([id, share]) => share * rows[stage][id]))));

function prepareRoundOptions(cohort, rounds, cap, basis, restore) {
  if (!rounds?.length || new Set(rounds.map(({ episode }) => episode)).size !== rounds.length) {
    throw new Error("Use distinct matched reviews");
  }
  const items = rounds.map((round) => ({ episode: round.episode,
    options: expectedScenarios(cohort, [round], cap, basis, false).map(({ rates, normalized }) => {
      const probabilities = laneProbabilities(round.stages, rates);
      const units = sum(round.lanes.map((lane, i) => lane.units * probabilities[i]));
      return { units, rates, gain: normalized.map((stage) =>
        Object.fromEntries(RULES.map((key) => [key, stage[key] * units]))) };
    }) }));
  return { cohort, items, restore, unitsFloor: sum(items.map(({ options }) => Math.min(...options.map(({ units }) => units)))) };
}

function concreteScenario(panel, indices, restored, rules = RULES) {
  const selected = panel.items.map(({ options }, i) => options[indices[i]]);
  const units = sum(selected.map((row) => row.units));
  return { cohort: panel.cohort, restoredRound: panel.items[restored]?.episode ?? null,
    vertices: indices, ratesByEpisode: selected.map(({ rates }, i) => ({ episode: panel.items[i].episode, ...rates })),
    normalized: selected[0].gain.map((_, stage) => Object.fromEntries(rules.map((key) => [key,
      sum(selected.map((row, i) => i === restored ? 0 : row.gain[stage][key])) / units
    ]))) };
}

function worstRoundSchedule(panel, weightsFor, rules = RULES) {
  let bestLower = Infinity, worstPercent = Infinity, witness = null;
  const restores = [-1, ...(panel.restore ? panel.items.map((_, i) => i) : [])];
  const gains = panel.items.map(({ episode, options }) => {
    const weights = weightsFor(episode);
    if (!weights) throw new Error("Expected fixed weights for every scored round");
    return options.map(({ gain }) => dot(weights, gain));
  });
  for (const restored of restores) {
    let ratio = 0;
    let found = false;
    for (let it = 0; it < 80; it++) {
      const chosen = panel.items.map(({ options }, i) => {
        let best = Infinity, index = 0;
        for (const [j, row] of options.entries()) {
          const residual = (i === restored ? 0 : gains[i][j]) - ratio * row.units;
          if (residual < best) { best = residual; index = j; }
        }
        return { index, residual: best, units: options[index].units, gain: i === restored ? 0 : gains[i][index] };
      });
      const next = sum(chosen.map((row) => row.gain)) / sum(chosen.map((row) => row.units));
      const residual = sum(chosen.map((row) => row.residual));
      // The independent minima give the exact residual for this ratio; unitsFloor bounds its slope.
      const lower = ratio + Math.min(0, residual) / panel.unitsFloor;
      if (next - lower <= EPS) {
        bestLower = Math.min(bestLower, lower);
        if (next < worstPercent) {
          worstPercent = next;
          witness = concreteScenario(panel, chosen.map(({ index }) => index), restored, rules);
        }
        found = true;
        break;
      }
      ratio = next;
    }
    if (!found) throw new Error("Worst-case ratio did not reach its numerical certificate");
  }
  return { lowerPercent: bestLower, upperPercent: worstPercent, scenario: witness };
}

function worstRoundScenario(panel, weights) {
  return worstRoundSchedule(panel, () => weights);
}

function fitRoundProfiles(panels, maxIterations = 60) {
  if (!panels.length || !Number.isSafeInteger(maxIterations) || maxIterations < 1) throw new Error("Need a bounded robust profile fit");
  const cuts = new Map();
  const add = (cut) => {
    const key = JSON.stringify([cut.cohort, cut.restoredRound, cut.vertices]);
    if (cuts.has(key)) return false;
    cuts.set(key, cut);
    return true;
  };
  for (const panel of panels) for (let k = 0; k < panel.items[0].options.length; k++) {
    for (const restored of [-1, ...(panel.restore ? panel.items.map((_, i) => i) : [])]) {
      add(concreteScenario(panel, panel.items.map(() => k), restored));
    }
  }
  const defaultWeights = panels[0].items[0].options[0].gain.map(() => ({ earliest: 1 }));
  let best = { weights: defaultWeights, lowerPercent: 0 }, latest, iterations = 0;
  do {
    iterations++;
    latest = profileCeiling([...cuts.values()], true);
    const margins = panels.map((panel) => worstRoundScenario(panel, latest.weights));
    const lowerPercent = Math.min(...margins.map((row) => row.lowerPercent));
    if (lowerPercent > best.lowerPercent + EPS) best = { weights: latest.weights, lowerPercent };
    if (latest.upperPercent - best.lowerPercent <= FIT_TOL) break;
    const added = margins.filter((row) => row.upperPercent < latest.achievedPercent - EPS)
      .map(({ scenario }) => add(scenario));
    if (!added.includes(true)) break;
  } while (iterations < maxIterations);
  const gapPercent = Math.max(0, latest.upperPercent - best.lowerPercent);
  return { ...best, upperPercent: latest.upperPercent, gapPercent, iterations, constraints: latest.constraints,
    status: gapPercent <= FIT_TOL ? "certified_to_tolerance" : "bounded_not_resolved", certificate: latest.certificate };
}

function cnyProfilePanels(qqq, original) {
  const cny = qqq.cnyValuation.delayProfileInput;
  const roster = (rows) => JSON.stringify(rows?.map(({ episode, entries, stages, mark }) => [episode, entries, stages, mark]));
  return Object.fromEntries(["earlyOpen", "earlyClose", "lateOpen", "lateClose"].map((name) => {
    const side = name.startsWith("early") ? "training" : "holdout";
    const fill = name.endsWith("Open") ? "open" : "close";
    const rows = cny?.[`common/${side}-${fill}`];
    if (!rows || roster(rows) !== roster(original[name])) throw new Error("USD and CNY valuations must use the same review roster");
    return [name, rows];
  }));
}

function evaluatePanels(panels, weights) {
  return Object.fromEntries(Object.entries(panels).map(([name, panel]) => {
    const { scenario: { normalized, ...witness }, ...bounds } = worstRoundScenario(panel, weights);
    return [name, { ...bounds, witness }];
  }));
}

function auditRoundMissProfiles(qqq, southern, funds) {
  const original = expectationPanels(qqq, southern);
  const fx = qqq.cnyValuation ? cnyProfilePanels(qqq, original) : null;
  if (funds && (!fx || funds.through !== qqq.through)) throw new Error("Match the fund endpoint and include earlier QQQ CNY valuation");
  if (funds) assertFundReviewEpisodes(funds.profiles, original.lateClose);
  return { scope: "historical_expected_share_bound_round_dependent_access_not_measured_probability_or_forecast",
    through: qqq.through, ...(fx ? { fxValuation: qqq.cnyValuation.coverage } : {}),
    ...(funds ? { fundCoverage: { scope: funds.scope, calendars: funds.calendars, fundingCentsPerStage: funds.fundingCentsPerStage } } : {}),
    results: Object.fromEntries(["zeroCost", "tenBps"].map((basis) => [basis,
      Object.fromEntries(RATE_CAPS.map((cap) => [100 * cap, Object.fromEntries([false, true].map((restore) => {
        const panels = Object.fromEntries(Object.entries(original).map(([name, rows]) => [name,
          prepareRoundOptions(name, rows, cap, basis, restore && !name.startsWith("southern"))
        ]));
        const { earlyOpen, earlyClose, ...holdout } = panels;
        const trained = fitRoundProfiles([earlyOpen, earlyClose]);
        const laterQqq = [holdout.lateOpen, holdout.lateClose];
        const result = { trained, fixedOnLater: evaluatePanels(holdout, trained.weights),
          hindsightQqq: fitRoundProfiles(laterQqq), hindsightWithSouthern: fitRoundProfiles(Object.values(holdout)) };
        if (fx) {
          const cnyPanel = (name, canRestore = restore) => prepareRoundOptions(`${name}Cny`, fx[name], cap, basis, canRestore);
          const cnyTrained = fitRoundProfiles([cnyPanel("earlyOpen"), cnyPanel("earlyClose")]);
          const cnyHoldout = { lateOpenCny: cnyPanel("lateOpen"), lateCloseCny: cnyPanel("lateClose") };
          result.currencyContrast = {
            usdFitRepriced: evaluatePanels(cnyHoldout, trained.weights),
            cnyTrained,
            cnyFitOnLater: evaluatePanels({ ...holdout, ...cnyHoldout }, cnyTrained.weights),
            hindsightAll: fitRoundProfiles([...Object.values(holdout), ...Object.values(cnyHoldout)])
          };
          if (funds) {
            const fundPanels = Object.fromEntries(Object.entries(funds.profiles).map(([name, rows]) =>
              [name, prepareRoundOptions(name, rows, cap, basis, restore)]));
            const list = Object.values(fundPanels);
            result.fundTransfer = {
              usdFitOnFunds: evaluatePanels(fundPanels, trained.weights),
              cnyFitOnFunds: evaluatePanels(fundPanels, cnyTrained.weights),
              ...(restore ? { unguardedCnyFitOnFunds: evaluatePanels(fundPanels,
                fitRoundProfiles([cnyPanel("earlyOpen", false), cnyPanel("earlyClose", false)]).weights) } : {}),
              hindsightThreeFunds: fitRoundProfiles(list),
              hindsightIncludingSouthern: fitRoundProfiles([...list, holdout.southernAnnounced, holdout.southernConstant200])
            };
          }
        }
        return [restore ? "restoreOneQqq" : "noRestore", result];
      }))]))
    ])) };
}

module.exports = { prepareRoundOptions, concreteScenario, worstRoundSchedule, worstRoundScenario, fitRoundProfiles, cnyProfilePanels,
  evaluatePanels, auditRoundMissProfiles };
