const { MENU, prepareQueueRounds, preparePath, queueScore, selectQueueMenu } = require("./qdii-review-delay-queue-walk");
const { orderedFundFolds } = require("./qdii-review-delay-walk");

function closurePaths(prepared, lot, weights) {
  const dated = (date, round) => {
    const result = preparePath(round, lot, weights);
    if (!result) return null;
    return { ...result, options: result.options.map((option) => ({ ...option, rates: { ...option.rates, closedDate: date } })) };
  };
  return { regular: dated(null, prepared),
    closed: prepared.closures.map(({ date, round }) => dated(date, round)) };
}

function combineClosurePaths({ regular, closed }) {
  if (!regular || closed.some((row) => !row)) return null;
  return { ...regular, options: [regular, ...closed].flatMap(({ options }) => options) };
}

function oneClosureAtMost(name, rounds, restore) {
  if (!rounds.length || rounds.some(({ regular, closed }) => !regular || closed.some((row) => !row))) return null;
  const common = rounds.map(({ regular }) => regular);
  let weakest = queueScore(name, common, restore, true);
  for (const [idx, { closed }] of rounds.entries()) for (const option of closed) {
    const options = common.slice();
    options[idx] = option;
    const score = queueScore(name, options, restore, true);
    if (score.lowerPercent < weakest.lowerPercent) weakest = score;
  }
  return weakest;
}

function auditClosureDelayWalk(funds, protocol) {
  const roster = orderedFundFolds(funds.profiles);
  const cap = 20000, lot = 80000;
  const panels = Object.entries(prepareQueueRounds(funds.panels, cap, lot, protocol, { includeClosures: true }));
  const grid = panels.map(([name, rounds]) => {
    if (rounds.length !== roster.length || rounds.some(({ episode }, i) => episode !== roster[i].episode)) {
      throw new Error("Capacity closures cannot change the paired review roster");
    }
    return { name, candidates: MENU.map((weights) => rounds.map((round) => closurePaths(round, lot, weights))) };
  });
  const calendar = (stress) => grid.map(({ name, candidates }) => ({ name,
    candidates: candidates.map((rows) => rows.map((row) => stress ? combineClosurePaths(row) : row.regular)) }));
  const normal = calendar(false), stressed = calendar(true);
  const fit = (training, restore) => roster.flatMap(({ episode, visibleBefore, indices }, at) => {
    if (indices.length < 2) return [];
    const choice = selectQueueMenu(training, indices, restore);
    return [{ episode, at, visibleBefore, trainingRounds: indices.map((i) => roster[i].episode), ...choice, selected: MENU[choice.index] }];
  });
  const trials = [false, true].flatMap((fitClosures) => [false, true].map((restoreInTraining) => {
    const folds = fit(fitClosures ? stressed : normal, restoreInTraining);
    const measure = (restore) => Object.fromEntries(grid.map(({ name, candidates }) => {
      const paths = folds.map(({ at, index }) => candidates[index][at]);
      return [name, { regular: queueScore(name, paths.map(({ regular }) => regular), restore),
        oneClosureTotal: oneClosureAtMost(name, paths, restore),
        oneClosurePerRound: queueScore(name, paths.map(combineClosurePaths), restore, true) }];
    }));
    return { fitClosures, restoreInTraining, folds, heldOut: measure(false), heldOutWithOneRestored: measure(true) };
  }));
  return { scope: "hypothetical_single_day_zero_quota_paired_closures_and_cutoffs_not_observed_suspensions",
    through: funds.through, capCents: cap, lotCents: lot,
    closuresByPanel: Object.fromEntries(panels.map(([name, rounds]) => [name, rounds.map(({ episode, closures }) =>
      ({ episode, dates: closures.map(({ date }) => date) }))])), trials };
}

module.exports = { closurePaths, combineClosurePaths, oneClosureAtMost, auditClosureDelayWalk };
