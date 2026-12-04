const { prepareFundedDepthVxn } = require("./qdii-funded-depth-vxn");
const { certifyCommonMixture } = require("./qdii-funded-depth-mix");

const EPS = 1e-8;
const DEFINITIONS = { onTimeConservative: { oneMiss: false, riskLags: [0], outage: false },
  oneMissConservative: { oneMiss: true, riskLags: [0], outage: false },
  oneMissAndOutageBothLags: { oneMiss: true, riskLags: [0, 1], outage: true } };

function vxnCandidates(cases, riskLags) {
  const cutoffs = [...new Set([0, 100, ...cases.flatMap(({ covered }) => covered.flatMap(({ ranks }) => riskLags.map((lag) => ranks[lag])))])]
    .sort((a, b) => a - b);
  return [{ direction: "earliest", threshold: null }, ...cutoffs.flatMap((threshold) =>
    ["aboveOrAt", "below"].map((direction) => ({ direction, threshold })))];
}

function selectedRows(covered, rule, sourceLag) {
  if (rule.direction === "earliest") return [];
  return covered.filter(({ ranks }) => waitsAtRank(rule, ranks[sourceLag]));
}

const waitsAtRank = (rule, rank) => rule.direction !== "earliest" &&
  (rank >= rule.threshold) === (rule.direction === "aboveOrAt");

function decisionEdge(rows, denom, i, lag, outage) {
  let gain = 0;
  const exposures = new Map();
  for (const row of rows) {
    const units = row.gains[i], date = row.sourceDates?.[lag];
    if (!Number.isFinite(units) || !date) throw new Error("Use verified dated signal payoffs");
    gain += units;
    if (outage) exposures.set(date, (exposures.get(date) ?? 0) + units);
  }
  let missingVxnDate = null, largest = 0;
  for (const [date, value] of exposures) if (value > largest) { largest = value; missingVxnDate = date; }
  return { edgePercent: 100 * (gain - largest) / denom, missingVxnDate };
}

function worstThreshold(panels, rule, { oneMiss, riskLags, outage }) {
  let weakest = null;
  for (const { era, names, scenarios } of panels) {
    for (const { missed, covered, denom } of scenarios) {
      if (!oneMiss && missed) continue;
      for (const lag of riskLags) {
        const retained = selectedRows(covered, rule, lag);
        for (const [i, valuation] of names.entries()) {
          const edge = decisionEdge(retained, denom[i], i, lag, outage);
          if (!weakest || edge.edgePercent < weakest.edgePercent) {
            weakest = { era, valuation, missed, publicationLag: 1 - lag, ...edge };
          }
        }
      }
    }
  }
  return weakest;
}

function fitThresholds(panels, mode) {
  const candidates = vxnCandidates(panels.flatMap(({ scenarios }) => scenarios)
    .filter(({ missed }) => mode.oneMiss || !missed), mode.riskLags);
  const scored = candidates.map((rule) => ({ rule, weakest: worstThreshold(panels, rule, mode) }));
  const best = (rows) => rows.reduce((a, b) => !a || b.weakest.edgePercent > a.weakest.edgePercent + EPS ? b : a, null);
  const waitsInEveryEra = scored.slice(1).filter(({ rule }) => panels.every(({ scenarios }) => scenarios.some(({ missed, covered }) =>
    (mode.oneMiss || !missed) && mode.riskLags.every((lag) => selectedRows(covered, rule, lag).length > 0))));
  return { candidateRules: scored.length, candidatesAhead: scored.filter(({ weakest }) => weakest.edgePercent > EPS).length,
    strongest: best(scored), rulesWithWaitInEveryEra: waitsInEveryEra.length, strongestWithWaitInEveryEra: best(waitsInEveryEra) };
}

function prepareThresholdPanels({ early, later, split }) {
  const panels = [early, later].map(({ lanes, market, vxn }, i) => {
    const checked = prepareFundedDepthVxn(lanes, market, vxn, { includeRealized: false });
    if (checked.status) throw new Error("Need matched funded threshold inputs: " + checked.status);
    const rounds = [...new Set(checked.rows.map(({ episode }) => episode).filter(Boolean))];
    if (Object.values(lanes).some((book) => i ? book.menus.some(({ nominal }) => nominal < split) :
      book.mark >= split || book.menus.some(({ labelReady }) => !labelReady || labelReady >= split))) {
      throw new Error("Threshold training must be fully settled before the later era");
    }
    return { era: i ? "later" : "earlier", lanes, names: checked.names, rounds, months: checked.rows.length,
      scenarios: [null, ...checked.rows.map(({ nominal }) => nominal)].map((missed) => ({ missed, ...checked.readCase(missed, null) })) };
  });
  if (panels[0].rounds.some((round) => panels[1].rounds.includes(round))) throw new Error("Threshold comparison cannot share market rounds");
  return panels;
}

function studyFundedVxnThresholds({ early, later, split }) {
  const scope = { split, authorizesChange: false, waitOpenings: 2 };
  const panels = prepareThresholdPanels({ early, later, split });
  const verify = ({ rule, weakest }) => {
    const panel = panels.find(({ era }) => era === weakest.era);
    const scenario = panel.scenarios.find(({ missed }) => missed === weakest.missed);
    const chosen = selectedRows(scenario.covered, rule, 1 - weakest.publicationLag)
      .filter(({ sourceDates }) => sourceDates[1 - weakest.publicationLag] !== weakest.missingVxnDate);
    const exact = panel.lanes[weakest.valuation].replay({ missed: weakest.missed, selected: new Map(chosen.map(({ nominal }) => [nominal, 2])) });
    if (!Number.isFinite(exact) || Math.abs(exact - weakest.edgePercent) > EPS) throw new Error("Threshold witness does not match full buys");
  };
  const modes = Object.fromEntries(Object.entries(DEFINITIONS).map(([name, mode]) => {
    const sameRuleAcrossEras = fitThresholds(panels, mode);
    const trainedOnlyEarlier = fitThresholds(panels.slice(0, 1), mode);
    const frozenLater = { rule: trainedOnlyEarlier.strongest.rule,
      weakest: worstThreshold(panels.slice(1), trainedOnlyEarlier.strongest.rule, mode) };
    for (const report of [sameRuleAcrossEras, trainedOnlyEarlier]) {
      verify(report.strongest);
      if (report.strongestWithWaitInEveryEra) verify(report.strongestWithWaitInEveryEra);
    }
    verify(frozenLater);
    return [name, { sameRuleAcrossEras, trainedOnlyEarlier, frozenLater }];
  }));
  return { ...scope, status: "historical_threshold_family_bound_not_new_forward_evidence", modes,
    periods: panels.map(({ era, months, rounds }) => ({ era, months, rounds })) };
}

const mixtureKeys = (rules) => rules.map((rule, i) => rule.direction === "earliest" ? "earliest" : String(i));
const activeScenarios = (panels, mode) => panels.flatMap(({ scenarios }) => scenarios).filter(({ missed }) => mode.oneMiss || !missed);

function thresholdMixBook(panels, rules, mode) {
  const keys = mixtureKeys(rules);
  const scenarios = panels.flatMap(({ era, lanes, names, scenarios }) =>
    scenarios.filter(({ missed }) => mode.oneMiss || !missed).flatMap(({ missed, covered, denom }) =>
      mode.riskLags.flatMap((lag) => {
        const byDate = Map.groupBy(covered, ({ sourceDates }) => sourceDates[lag]);
        const sorted = covered.slice().sort((a, b) => a.ranks[lag] - b.ranks[lag]);
        return names.flatMap((valuation, i) => {
          const scale = 100 / denom[i], values = [0];
          for (const { gains } of sorted) values.push(values.at(-1) + gains[i] * scale);
          const base = rules.map((rule) => {
            if (rule.direction === "earliest") return 0;
            let low = 0, high = sorted.length;
            while (low < high) {
              const mid = (low + high) >> 1;
              if (sorted[mid].ranks[lag] < rule.threshold) low = mid + 1;
              else high = mid;
            }
            return rule.direction === "below" ? values[low] : values.at(-1) - values[low];
          });
          return [null, ...(mode.outage ? byDate.keys() : [])].map((missingVxnDate) => ({
            era, valuation, missed, lag, covered, missingVxnDate, base, lane: lanes[valuation],
            omitted: (byDate.get(missingVxnDate) ?? []).map((r) => ({ rank: r.ranks[lag], edge: r.gains[i] * scale }))
          }));
        });
      })));
  const payoff = ({ base, omitted }, i) => base[i] -
    omitted.reduce((sum, { rank, edge }) => sum + (waitsAtRank(rules[i], rank) ? edge : 0), 0);
  const describe = ({ era, valuation, missed, lag, missingVxnDate }) => ({
    era, valuation, missed, publicationLag: 1 - lag, missingVxnDate
  });
  // One path (including a missing observation) is shared by the entire policy mixture.
  const exact = (scenario, j) => {
    const { covered, missingVxnDate, lag, missed, lane } = scenario;
    const selected = selectedRows(covered, rules[j], lag)
      .filter(({ sourceDates }) => sourceDates[lag] !== missingVxnDate).map(({ nominal }) => nominal);
    const id = selected.join(",");
    scenario.replay ??= new Map();
    if (!scenario.replay.has(id)) scenario.replay.set(id, lane.replay({ missed, selected: new Map(selected.map((m) => [m, 2])) }));
    const edge = scenario.replay.get(id);
    if (!Number.isFinite(edge) || Math.abs(edge - payoff(scenario, j)) > EPS) {
      throw new Error("VXN mixture certificate does not match the full queue");
    }
    return edge;
  };
  const parts = (weights) => Object.entries(weights).map(([key, weight]) => [keys.indexOf(key), weight]);
  const weighted = (scenario, selected, score) => selected.reduce((sum, [j, w]) => sum + w * score(scenario, j), 0);
  const weakest = (weights) => {
    const selected = parts(weights);
    let worst, floor = Infinity;
    for (const s of scenarios) {
      const edge = weighted(s, selected, payoff);
      if (edge < floor) { worst = s; floor = edge; }
    }
    if (Math.abs(weighted(worst, selected, exact) - floor) > EPS) throw new Error("VXN mixture weakest path is inconsistent");
    return { ...describe(worst), edgePercent: floor };
  };
  const certify = () => {
    const fit = certifyCommonMixture(keys, scenarios, payoff);
    const support = fit.certificate.map(({ index, weight }) => ({ weight, scenario: scenarios[index] }));
    const dual = rules.map((_, j) => support.reduce((sum, { scenario, weight }) => sum + weight * exact(scenario, j), 0));
    const upper = Math.max(...dual);
    const worst = weakest(fit.weights);
    if (Math.abs(upper - fit.certifiedUpperPercent) > EPS || Math.abs(upper - worst.edgePercent) > EPS) {
      throw new Error("VXN mixture upper bound does not match its full replay");
    }
    return { candidateRules: rules.length, scenarios: scenarios.length, worst, certifiedUpperPercent: upper,
      weights: parts(fit.weights).map(([j, weight]) => ({ rule: rules[j], weight })),
      certificate: support.map(({ scenario, weight }) => ({ ...describe(scenario), weight })),
      solverWeights: fit.weights };
  };
  return { certify, weakest };
}

function studyFundedVxnThresholdMix({ early, later, split }) {
  const panels = prepareThresholdPanels({ early, later, split });
  const modes = Object.fromEntries(Object.entries(DEFINITIONS).map(([key, mode]) => {
    const mixedRules = (sample) => vxnCandidates(activeScenarios(sample, mode), mode.riskLags);
    const full = thresholdMixBook(panels, mixedRules(panels), mode).certify();
    const earlyRules = mixedRules(panels.slice(0, 1));
    const { solverWeights, ...trainedOnlyEarlier } = thresholdMixBook(panels.slice(0, 1), earlyRules, mode).certify();
    const { solverWeights: _, ...sameRuleAcrossEras } = full;
    const frozenLater = thresholdMixBook(panels.slice(1), earlyRules, mode).weakest(solverWeights);
    return [key, { sameRuleAcrossEras, trainedOnlyEarlier, frozenLater }];
  }));
  return { split, authorizesChange: false, waitOpenings: 2,
    status: "historical_expected_whole_policy_mixture_bound_not_shared_orders_or_forward_evidence", modes,
    periods: panels.map(({ era, months, rounds }) => ({ era, months, rounds })) };
}

module.exports = { studyFundedVxnThresholds, studyFundedVxnThresholdMix, thresholdMixBook, vxnCandidates, worstThreshold, fitThresholds };
