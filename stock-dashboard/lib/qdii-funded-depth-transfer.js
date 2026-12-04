const { selectionSignReference, frozenSignReference } = require("./top-up-round-sign-reference");

const EPS = 1e-10;

function actions(lags) {
  const rules = lags.map((lag) => ({ name: "fixed" + lag, gate: null, whenTrue: lag, whenFalse: lag }));
  for (const gate of ["depth20", "drop2"]) for (const whenTrue of lags) for (const whenFalse of lags) {
    if (whenTrue === whenFalse) continue;
    rules.push({ name: gate + "_" + whenTrue + "_" + whenFalse, gate, whenTrue, whenFalse });
  }
  return rules;
}

const chooseFor = (rule) => (state) => state ? (!rule.gate || state[rule.gate] ? rule.whenTrue : rule.whenFalse) : 0;
const MODES = ["onTime", "atMostOneMiss", "atMostOneMissAndOneRoundRevert"];
const groupByRound = (menus) => Map.groupBy(menus.filter(({ episode }) => episode), ({ episode }) => episode);

function scoreDeepRule(lane, rule, verify = false) {
  return scoreDeepChoices(lane, chooseFor(rule), verify);
}

function buildDeepScenarioScorer(lane, choose) {
  const { menus, lags } = lane;
  const parts = menus.map((row) => ({ nominal: row.nominal, episode: row.episode,
    onTime: row.timely[lags.indexOf(choose(row.timelyState, row.episode))],
    delayed: row.late[lags.indexOf(choose(row.lateState, row.episode))] }));
  const base = parts.reduce((sum, row) => sum + row.onTime.base, 0);
  const gain = parts.reduce((sum, row) => sum + row.onTime.gain, 0);
  const roundGains = new Map();
  for (const { episode, onTime } of parts) if (episode) roundGains.set(episode, (roundGains.get(episode) ?? 0) + onTime.gain);
  const edge = (row, omitted) => {
    const omitGain = omitted === null ? 0 : roundGains.get(omitted);
    const effect = row && row.episode !== omitted ? row.delayed.gain - row.onTime.gain : 0;
    const denominator = base + (row ? row.delayed.base - row.onTime.base : 0);
    return 100 * (gain - omitGain + effect) / denominator;
  };
  return { parts, rounds: [...roundGains.keys()], edge, onTime: 100 * gain / base };
}

function scoreDeepChoices(lane, choose, verify = false) {
  const inputs = buildDeepScenarioScorer(lane, choose);
  const { parts, rounds, edge } = inputs;
  const misses = [null, ...parts];
  const weakest = (omissions) => {
    let worst = null;
    for (const omitted of omissions) for (const row of misses) {
      const edgePercent = edge(row, omitted);
      if (!worst || edgePercent < worst.edgePercent) worst = { missed: row?.nominal ?? null, omitted, edgePercent };
    }
    return worst;
  };
  const outcomes = { onTime: { missed: null, omitted: null, edgePercent: inputs.onTime },
    atMostOneMiss: weakest([null]), atMostOneMissAndOneRoundRevert: weakest([null, ...rounds]) };
  if (verify) for (const point of Object.values(outcomes)) {
    const value = lane.replay({ choose, ...point });
    if (value === null || Math.abs(value - point.edgePercent) > 1e-8) throw new Error("Frozen deep rule must reconcile to continuous fills");
  }
  return { ...outcomes, waits: lane.menus.filter((row) => choose(row.timelyState, row.episode) > 0).length };
}

function scoreRoundBalancedRule(lane, rule) {
  const groups = [...groupByRound(lane.menus)].map(([episode, menus]) => ({
    episode, receipts: menus.length, ...scoreDeepRule({ ...lane, menus }, rule)
  }));
  const weight = groups.length || 1;
  const all = groups.reduce((sum, { onTime }) => sum + onTime.edgePercent, 0);
  const weakest = (canRevert) => {
    let worst = { missed: null, omitted: null, edgePercent: all / weight };
    for (const omitted of [null, ...(canRevert ? groups : [])]) {
      const fixed = all - (omitted?.onTime.edgePercent ?? 0);
      for (const affected of [null, ...groups]) {
        if (affected && affected === omitted) continue;
        const change = affected ? affected.atMostOneMiss.edgePercent - affected.onTime.edgePercent : 0;
        const edgePercent = (fixed + change) / weight;
        if (edgePercent < worst.edgePercent) {
          worst = { missed: affected?.atMostOneMiss.missed ?? null, omitted: omitted?.episode ?? null, edgePercent };
        }
      }
    }
    return worst;
  };
  return { onTime: { missed: null, omitted: null, edgePercent: all / weight },
    atMostOneMiss: weakest(false), atMostOneMissAndOneRoundRevert: weakest(true),
    groups: groups.map(({ episode, receipts }) => ({ episode, receipts })) };
}

function studyDeepRuleTransfer(early, later, split, { balanceRounds = false } = {}) {
  const scope = { split, authorizesChange: false };
  const names = Object.keys(later);
  if (!early || !names.length || names.some((name) => !later[name])) return { ...scope, status: "unverified_lanes" };
  if (early.mark >= split || early.menus.at(-1)?.nominal >= split || names.some((name) =>
    later[name].menus[0]?.nominal < split || later[name].lags.join(",") !== early.lags.join(","))) {
    return { ...scope, status: "training_and_validation_not_aligned" };
  }
  const rounds = (lane) => [...new Set(lane.menus.map(({ episode }) => episode).filter(Boolean))];
  const trainingRounds = rounds(early);
  const validationRounds = [...new Set(names.flatMap((name) => rounds(later[name])))];
  const overlap = trainingRounds.filter((episode) => validationRounds.includes(episode));
  if (overlap.length) return { ...scope, status: "shared_drawdown_rounds", overlap };
  const candidates = actions(early.lags);
  const train = candidates.map((rule) => ({ rule, training: balanceRounds ? scoreRoundBalancedRule(early, rule) : scoreDeepRule(early, rule) }));
  const picks = (allowed) => Object.fromEntries(MODES.map((mode) => {
    let best = allowed[0];
    for (const row of allowed.slice(1)) {
      if (row.training[mode].edgePercent > best.training[mode].edgePercent + EPS) best = row;
    }
    const training = balanceRounds ? best.training : scoreDeepRule(early, best.rule, true);
    const validation = Object.fromEntries(names.map((name) => [name, scoreDeepRule(later[name], best.rule, true)]));
    return [mode, { rule: best.rule, training, validation,
      weakestValidation: Object.fromEntries(MODES.map((label) => [label,
        Math.min(...names.map((name) => validation[name][label].edgePercent))])) }];
  }));
  return { ...scope, status: "historical_time_transfer_not_new_forward_evidence", candidates: candidates.length,
    trainingMark: early.mark, trainingMonths: early.menus.length, trainingEligible: early.menus.filter(({ episode }) => episode).length,
    trainingRounds, validationMonths: Object.fromEntries(names.map((name) => [name, later[name].menus.length])),
    validationRounds, fixedOnly: picks(train.filter(({ rule }) => !rule.gate)), fixedOrGated: picks(train) };
}

function studyDeepSelectionReference(early, later, split) {
  const scope = { split, authorizesChange: false };
  const names = Object.keys(later);
  if (!early || !names.length || names.some((name) => !later[name])) return { ...scope, status: "unverified_lanes" };
  if (early.mark >= split || early.menus.some(({ nominal }) => nominal >= split) || names.some((name) =>
    later[name].menus.some(({ nominal }) => nominal < split) || later[name].lags.join(",") !== early.lags.join(","))) {
    return { ...scope, status: "training_and_validation_not_aligned" };
  }
  const training = groupByRound(early.menus), validation = names.map((name) => groupByRound(later[name].menus));
  const rounds = [...validation[0].keys()];
  if (rounds.some((episode) => training.has(episode))) return { ...scope, status: "shared_drawdown_rounds" };
  if (validation.some((book) => book.size !== rounds.length || rounds.some((episode) =>
    book.get(episode)?.map(({ nominal }) => nominal).join(",") !==
      validation[0].get(episode).map(({ nominal }) => nominal).join(",")))) {
    return { ...scope, status: "unmatched_validation_rounds" };
  }
  const candidates = actions(early.lags);
  const vector = (lane, book, ids, rule) => ids.map((episode) =>
    scoreDeepRule({ ...lane, menus: book.get(episode) }, rule).onTime.edgePercent);
  const earlyIds = [...training.keys()];
  const vectors = (rules) => Object.fromEntries(rules.map((rule) => [rule.name, vector(early, training, earlyIds, rule)]));
  const all = vectors(candidates);
  const fixed = selectionSignReference(Object.fromEntries(candidates.filter(({ gate }) => !gate)
    .map(({ name }) => [name, all[name]])));
  const full = selectionSignReference(all);
  if (!fixed || !full || !rounds.length) return { ...scope, status: "unsupported_round_reference" };
  const frozen = (selection) => {
    const rule = candidates.find(({ name }) => name === selection.selectedRule);
    return frozenSignReference(Object.fromEntries(names.map((name, i) =>
      [name, vector(later[name], validation[i], rounds, rule)])));
  };
  const fixedValidation = frozen(fixed), fullValidation = frozen(full);
  if (!fixedValidation || !fullValidation) return { ...scope, status: "unsupported_round_reference" };
  return { ...scope, status: "historical_sign_symmetry_reference_only", trainingRounds: earlyIds, validationRounds: rounds,
    fixedOnly: { training: fixed, lockedValidation: fixedValidation },
    fixedOrGated: { training: full, lockedValidation: fullValidation } };
}

function studyDeepRoundWalk(history, later, { balanceRounds = false } = {}) {
  const MIN_ROUNDS = 3, names = Object.keys(later);
  const base = { minTrainingRounds: MIN_ROUNDS, authorizesChange: false };
  if (!history || !names.length || names.some((name) => !later[name] || later[name].lags.join(",") !== history.lags.join(","))) {
    return { ...base, status: "unverified_lanes" };
  }
  const rounds = Map.groupBy(names.flatMap((name) => later[name].menus.filter(({ episode }) => episode)), ({ episode }) => episode);
  if ([...rounds.values()].some((rows) => rows.some(({ firstOpening }) => !firstOpening)) ||
      history.menus.some(({ firstOpening, labelReady }) => !firstOpening || !labelReady || firstOpening >= labelReady)) {
    return { ...base, status: "missing_outcome_publication_bound" };
  }
  const candidates = actions(history.lags);
  const rows = [...rounds].sort(([a], [b]) => a.localeCompare(b)).map(([episode, observations]) => {
    const cutoff = observations.map(({ firstOpening }) => firstOpening).toSorted()[0];
    const complete = history.menus.filter((row) => row.labelReady < cutoff && (!row.episode || row.episode < episode));
    const trainingRounds = [...new Set(complete.map((row) => row.episode).filter(Boolean))].sort();
    const selected = Object.fromEntries(MODES.map((mode) => [mode, { rule: candidates[0], edgePercent: 0 }]));
    if (trainingRounds.length >= MIN_ROUNDS) {
      for (const rule of candidates) {
        const lane = { ...history, menus: complete };
        const scored = balanceRounds ? scoreRoundBalancedRule(lane, rule) : scoreDeepRule(lane, rule);
        for (const mode of MODES) {
          if (scored[mode].edgePercent > selected[mode].edgePercent + EPS) {
            selected[mode] = { rule, edgePercent: scored[mode].edgePercent };
          }
        }
      }
    }
    return { episode, cutoff, trainingRounds, trainingMonths: complete.length,
      latestTrainingMark: complete.map(({ labelReady }) => labelReady).toSorted().at(-1) ?? null, selected,
      ...(balanceRounds ? { qualifyingReceiptsByRound: Object.fromEntries([...groupByRound(complete)]
        .map(([id, receipts]) => [id, receipts.length])) } : {}) };
  });
  const plan = new Map(rows.map((row) => [row.episode, row]));
  const validation = Object.fromEntries(MODES.map((mode) => {
    const choose = (state, episode) => plan.has(episode) ? chooseFor(plan.get(episode).selected[mode].rule)(state) : 0;
    const byValuation = Object.fromEntries(names.map((name) => [name, scoreDeepChoices(later[name], choose, true)]));
    return [mode, { byValuation, weakestValidation: Object.fromEntries(MODES.map((label) =>
      [label, Math.min(...names.map((name) => byValuation[name][label].edgePercent))])) }];
  }));
  return { ...base, status: "historical_round_walk_not_prospective", candidates: candidates.length, rounds: rows, validation };
}

module.exports = { studyDeepRuleTransfer, scoreDeepRule, studyDeepRoundWalk, scoreRoundBalancedRule, studyDeepSelectionReference,
  buildDeepScenarioScorer, chooseFor, enumerateDeepRules: actions };
