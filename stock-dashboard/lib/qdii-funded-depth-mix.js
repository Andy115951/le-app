const { buildFundedDepthMenus } = require("./qdii-funded-depth-whole");
const { buildDeepScenarioScorer, chooseFor, enumerateDeepRules } = require("./qdii-funded-depth-transfer");
const { phaseInputs, fundedPhaseDays } = require("./qdii-funded-depth-phase-sensitivity");
const { fitStageSubset } = require("./top-up-review-stage-mix");
const { isDate } = require("./drawdown-vxn-study");
const { isDeepStrictEqual } = require("node:util");

const EPS = 1e-8;
const LAGS = Array.from({ length: 11 }, (_, i) => i);
const MODES = { onTime: [false, false], atMostOneMiss: [true, false], atMostOneMissAndOneRoundRevert: [true, true] };

function weakestMixture(keys, scenarios, payoff, weights) {
  const active = Object.entries(weights).map(([key, weight]) => [keys.indexOf(key), weight]);
  let row = 0, floor = Infinity;
  for (const [i, scenario] of scenarios.entries()) {
    const value = active.reduce((sum, [j, weight]) => sum + weight * payoff(scenario, j), 0);
    if (!Number.isFinite(value)) throw new Error("Missing common policy scenario");
    if (value < floor) { floor = value; row = i; }
  }
  return { row, floor };
}

function certifyCommonMixture(keys, scenarios, payoff) {
  if (keys[0] !== "earliest" || keys.length < 2 || new Set(keys).size !== keys.length || !scenarios.length) {
    throw new Error("Use a common zero baseline and fixed policy menu");
  }
  const tested = new Set();
  const weakest = (weights) => weakestMixture(keys, scenarios, payoff, weights);
  tested.add(weakest({ [keys[1]]: 1 }).row);
  for (let iteration = 0; iteration < 250; iteration++) {
    const indices = [...tested];
    const matrix = Object.fromEntries(keys.map((key, j) => [key, indices.map((i) => payoff(scenarios[i], j))]));
    const fit = fitStageSubset(matrix);
    const { row, floor } = weakest(fit.weights);
    if (fit.upperPercent - floor <= EPS && floor - fit.upperPercent <= EPS) {
      return { weights: fit.weights, achievedPercent: floor, certifiedUpperPercent: fit.upperPercent, worstIndex: row,
        certificate: indices.flatMap((index, i) => fit.scenarioWeights[i] > 0 ? [{ index, weight: fit.scenarioWeights[i] }] : []),
        constraintsCheckedBySolver: tested.size };
    }
    if (tested.has(row)) throw new Error("The payoff certificate does not match the full scenario set");
    tested.add(row);
  }
  throw new Error("Deep funding mixture did not converge to a full scenario certificate");
}

function prepareMixBook(books, lags) {
  const rules = enumerateDeepRules(lags), keys = rules.map(({ name }) => name === "fixed0" ? "earliest" : name);
  const scoring = books.map(({ lane }) => rules.map((rule) => buildDeepScenarioScorer(lane, chooseFor(rule))));
  const describe = ({ k, receipt, omitted }) => ({ payday: books[k].payday, valuation: books[k].valuation,
    missed: books[k].lane.menus[receipt]?.nominal ?? null, omitted });
  const payoff = ({ k, receipt, omitted }, j) => {
    const s = scoring[k][j];
    return s.edge(s.parts[receipt], omitted);
  };
  const exactRows = new Map();
  const exact = (scenario, j) => {
    const key = [scenario.k, scenario.receipt, scenario.omitted].join(":");
    if (!exactRows.has(key)) exactRows.set(key, []);
    const row = exactRows.get(key);
    if (row[j] === undefined) {
      const { missed, omitted } = describe(scenario);
      const value = books[scenario.k].lane.replay({ choose: chooseFor(rules[j]), missed, omitted });
      if (value === null || Math.abs(value - payoff(scenario, j)) > EPS) {
        throw new Error("Full simulation disagrees with a certified common path");
      }
      row[j] = value;
    }
    return row[j];
  };
  const enumerate = (miss, omit, include = () => true) => books.flatMap((book, k) => {
    if (!include(book)) return [];
    const { parts, rounds } = scoring[k][0];
    return (omit ? [null, ...rounds] : [null]).flatMap((omitted) =>
      Array.from({ length: miss ? parts.length + 1 : 1 }, (_, i) => ({ k, receipt: i - 1, omitted })));
  });
  const exactMixture = (s, weights) => Object.entries(weights).reduce((sum, [key, w]) => sum + w * exact(s, keys.indexOf(key)), 0);
  const run = (miss, omit, include) => {
    const scenarios = enumerate(miss, omit, include);
    const fit = certifyCommonMixture(keys, scenarios, payoff);
    const certificate = fit.certificate.map(({ index, weight }) => ({ ...describe(scenarios[index]), weight }));
    const supporting = fit.certificate.map(({ index, weight }) => ({ weight, ...scenarios[index] }));
    const dualEdges = rules.map((_, j) => supporting.reduce((sum, s) => sum + s.weight * exact(s, j), 0));
    const upper = Math.max(...dualEdges);
    const lower = exactMixture(scenarios[fit.worstIndex], fit.weights);
    if (Math.abs(upper - fit.certifiedUpperPercent) > EPS || Math.abs(lower - fit.achievedPercent) > EPS) {
      throw new Error("The full queue does not reconcile to the certified mix bounds");
    }
    return { scenarios: scenarios.length, weights: fit.weights, worst: { ...describe(scenarios[fit.worstIndex]), edgePercent: lower },
      achievedPercent: fit.achievedPercent, certifiedUpperPercent: fit.certifiedUpperPercent,
      certificateRuleCounts: { belowEarliest: dualEdges.filter((v) => v < -EPS).length,
        atEarliest: dualEdges.filter((v) => Math.abs(v) <= EPS).length, aboveEarliest: dualEdges.filter((v) => v > EPS).length },
      constraintsCheckedBySolver: fit.constraintsCheckedBySolver, certificate };
  };
  const frozen = (weights, miss, omit) => {
    const scenarios = enumerate(miss, omit);
    const { row, floor } = weakestMixture(keys, scenarios, payoff, weights);
    if (Math.abs(exactMixture(scenarios[row], weights) - floor) > EPS) {
      throw new Error("Frozen common mixture does not match its full replay");
    }
    return { scenarios: scenarios.length, ...describe(scenarios[row]), edgePercent: floor };
  };
  return { run, frozen, candidates: keys.length };
}

function certifyFundedDepthMix(inputs) {
  const scope = { authorizesChange: false };
  const panel = phaseInputs(inputs);
  if (!panel) return { ...scope, status: "no_matched_inputs" };
  const { lanes, common, mark } = panel, fundingMonths = new Set(common);
  const books = fundedPhaseDays.flatMap((payday) => Object.entries(lanes).map(([valuation, options]) => ({ payday, valuation,
    lane: buildFundedDepthMenus({ ...options, fundingMonths, payday, markAtEnd: true }, LAGS) })));
  if (books.some(({ lane }) => !lane || lane.menus.length !== common.length || lane.mark !== mark)) {
    return { ...scope, status: "unverified_phase_principal" };
  }
  const { run, candidates } = prepareMixBook(books, LAGS);
  const monthEnd = ({ payday }) => payday === 28;
  return { ...scope, status: "historical_hindsight_fixed_whole_sleeve_mixture_not_shared_quotas", mark,
    fundingMonths: common.length, candidates, modes: { onTime: run(false, false),
      atMostOneMiss: run(true, false), atMostOneMissAndOneRoundRevert: run(true, true) },
    originalPayday28: { onTime: run(false, false, monthEnd), atMostOneMiss: run(true, false, monthEnd),
      atMostOneMissAndOneRoundRevert: run(true, true, monthEnd) } };
}

function checkTransfer(early, later, split) {
  const valuations = Object.keys(later);
  if (!early?.menus?.length || !valuations.length || valuations.some((name) => !later[name]?.menus?.length)) {
    return { status: "unverified_lanes" };
  }
  if (!isDate(split) || !isDate(early.mark) || early.mark >= split || early.menus.some(({ nominal, firstOpening, labelReady }) =>
    !isDate(nominal) || !isDate(firstOpening) || !isDate(labelReady) || nominal > firstOpening ||
    firstOpening >= labelReady || labelReady >= split) || valuations.some((name) =>
    later[name].lags.join() !== early.lags.join() || later[name].menus.some(({ nominal }) => !isDate(nominal) || nominal < split))) {
    return { status: "training_and_validation_not_aligned" };
  }
  const reference = later[valuations[0]];
  if (valuations.some((name) => later[name].menus.length !== reference.menus.length ||
      later[name].menus.some((row, i) => row.nominal !== reference.menus[i].nominal || row.episode !== reference.menus[i].episode))) {
    return { status: "unmatched_validation_receipts" };
  }
  const rounds = (lane) => [...new Set(lane.menus.map(({ episode }) => episode).filter(Boolean))];
  const trainingRounds = rounds(early), validationRounds = rounds(reference);
  if (trainingRounds.some((episode) => validationRounds.includes(episode))) return { status: "shared_drawdown_rounds" };
  return { valuations, trainingRounds, validationRounds, reference };
}

function studyFundedDepthMixTransfer(early, later, split) {
  const scope = { authorizesChange: false, split };
  const { status, valuations, trainingRounds, validationRounds, reference } = checkTransfer(early, later, split);
  if (status) return { ...scope, status };
  const training = prepareMixBook([{ payday: 28, valuation: "index", lane: early }], early.lags);
  const validation = prepareMixBook(valuations.map((valuation) => ({ payday: 28, valuation, lane: later[valuation] })), early.lags);
  const locks = Object.fromEntries(Object.entries(MODES).map(([name, [miss, omit]]) => {
    const trained = training.run(miss, omit);
    return [name, { trained, frozenValidation: Object.fromEntries(Object.entries(MODES).map(([mode, args]) =>
      [mode, validation.frozen(trained.weights, ...args)])) }];
  }));
  return { ...scope, status: "historical_fixed_mixture_transfer_not_new_forward_evidence", candidates: training.candidates,
    trainingMonths: early.menus.length, validationMonths: reference.menus.length, trainingMark: early.mark,
    trainingRounds, validationRounds, locks };
}

function studyFundedDepthMixTrainingSensitivity(early, options, later, split) {
  const scope = { authorizesChange: false, split };
  const original = checkTransfer(early, later, split);
  if (original.status) return { ...scope, status: original.status };
  const { valuations } = original;
  const lags = early.lags;
  const full = buildFundedDepthMenus(options, lags);
  const extended = checkTransfer(full, later, split);
  if (extended.status) return { ...scope, status: extended.status };
  const extendedByDate = new Map(full.menus.map((row) => [row.nominal, row]));
  if (full.menus[0].nominal >= early.menus[0].nominal || full.mark !== early.mark ||
      early.menus.some((row) => !isDeepStrictEqual(row, extendedByDate.get(row.nominal)))) {
    return { ...scope, status: "extended_sample_not_a_strict_superset" };
  }
  const books = [{ valuation: "original", lane: early }, { valuation: "extended", lane: full }];
  for (const omitted of extended.trainingRounds) {
    const keep = full.menus.filter(({ episode }) => episode !== omitted);
    const fundingMonths = new Set(keep.map(({ nominal }) => nominal.slice(0, 7)));
    const lane = buildFundedDepthMenus({ ...options, fundingMonths }, lags);
    const checked = checkTransfer(lane, later, split);
    if (checked.status || !isDeepStrictEqual(lane.menus, keep)) {
      return { ...scope, status: "training_omission_not_replayable" };
    }
    books.push({ valuation: `without_${omitted}`, lane });
  }
  const tagged = books.map((book) => ({ ...book, payday: 28 }));
  const training = prepareMixBook(tagged, lags);
  const validation = prepareMixBook(valuations.map((valuation) => ({ payday: 28, valuation, lane: later[valuation] })), lags);
  const results = Object.fromEntries(Object.entries(MODES).map(([mode, args]) => {
    const fit = (include) => {
      const trained = training.run(...args, include);
      return { trained, later: validation.frozen(trained.weights, ...args) };
    };
    return [mode, { byTrainingSample: Object.fromEntries(books.map(({ valuation }) =>
      [valuation, fit((book) => book.valuation === valuation)])), joint: fit() }];
  }));
  return { ...scope, status: "historical_training_round_sensitivity_not_fresh_evidence", candidates: training.candidates,
    books: Object.fromEntries(books.map(({ valuation, lane }) => [valuation, {
      months: lane.menus.length, mark: lane.mark, firstNominal: lane.menus[0].nominal,
      eligibleByRound: Object.fromEntries([...Map.groupBy(lane.menus.filter(({ episode }) => episode), ({ episode }) => episode)]
        .map(([id, rows]) => [id, rows.length]))
    }])), results };
}

module.exports = { certifyFundedDepthMix, certifyCommonMixture, studyFundedDepthMixTransfer, studyFundedDepthMixTrainingSensitivity };
