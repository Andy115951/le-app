const { isDate } = require("./drawdown-vxn-study");
const { prepareRoundOptions, worstRoundSchedule, fitRoundProfiles } = require("./top-up-round-miss-profiles");

const DAY_MS = 86_400_000;
const MARK_BUFFER_DAYS = 14;
const EARLIEST = [{ earliest: 1 }, { earliest: 1 }];

function orderedFundFolds(profiles, fromMarkBuffer = MARK_BUFFER_DAYS) {
  const panels = Object.values(profiles);
  if (!Number.isSafeInteger(fromMarkBuffer) || fromMarkBuffer < 0 || !panels.length || !panels[0].length ||
      panels.some((rows) => rows.length !== panels[0].length || rows.some(({ episode, entries, mark }, i) =>
        !isDate(episode) || !isDate(mark) || episode !== panels[0][i].episode || (i && rows[i - 1].episode >= episode) ||
        !entries?.length || entries.some((date) => !isDate(date) || date < episode || date >= mark)))) {
    throw new Error("Need ordered, matched mature fund rounds on every dealing calendar");
  }
  const roster = panels[0].map(({ episode }, i) => ({ episode, lastTrainingMark: panels.map((rows) => rows[i].mark).sort().at(-1) }));
  return roster.map(({ episode }, i) => {
    const visibleBefore = new Date(Date.parse(episode) - fromMarkBuffer * DAY_MS).toISOString().slice(0, 10);
    return { episode, visibleBefore, indices: roster.slice(0, i).flatMap(({ lastTrainingMark }, j) => lastTrainingMark < visibleBefore ? [j] : []) };
  });
}

function walkFundProfiles(profiles, { minTraining, cap, basis, restoreInTraining, markBuffer = MARK_BUFFER_DAYS, olderByPanel }) {
  if (!Number.isSafeInteger(minTraining) || minTraining < 2) throw new Error("A refit needs at least two prior mature rounds");
  const roster = orderedFundFolds(profiles, markBuffer);
  const names = Object.keys(profiles);
  for (const [name, rows] of Object.entries(olderByPanel ?? {})) {
    if (!names.includes(name) || !rows.length || rows.some(({ episode, mark }) => episode >= roster[0].episode || mark >= roster[0].episode)) {
      throw new Error("Additional calibration rounds must precede the entire test roster");
    }
    orderedFundFolds({ [name]: rows }, markBuffer);
  }
  const panelsFor = (idx, restore) => names.map((name) =>
    prepareRoundOptions(name, idx.map((j) => profiles[name][j]), cap, basis, restore));
  const score = (panel, weightsFor) => {
    const { lowerPercent, upperPercent, scenario } = worstRoundSchedule(panel, weightsFor);
    return { lowerPercent, upperPercent, restoredRound: scenario.restoredRound };
  };
  const folds = roster.map(({ episode, visibleBefore, indices }, i) => {
    const older = Object.fromEntries(Object.entries(olderByPanel ?? {}).map(([name, rows]) =>
      [name, rows.filter(({ mark }) => mark < visibleBefore)]));
    const fit = indices.length >= minTraining ? fitRoundProfiles(olderByPanel ? names.map((name) =>
      prepareRoundOptions(name, [...(older[name] ?? []), ...indices.map((j) => profiles[name][j])], cap, basis, restoreInTraining))
      : panelsFor(indices, restoreInTraining)) : null;
    const weights = fit?.weights ?? EARLIEST;
    return { episode, visibleBefore, trainingEpisodes: indices.map((j) => roster[j].episode),
      fitted: Boolean(fit), weights,
      ...(olderByPanel && fit ? { earlierTrainingByPanel: Object.fromEntries(Object.entries(older).map(([name, rows]) =>
        [name, rows.map(({ episode }) => episode)])) } : {}),
      trainingEdgePercent: fit?.lowerPercent ?? null, trainingUpperPercent: fit?.upperPercent ?? null,
      onThisRound: Object.fromEntries(panelsFor([i], false).map((panel) => [panel.cohort, score(panel, () => weights)])) };
  });
  const byEpisode = new Map(folds.map(({ episode, weights }) => [episode, weights]));
  const aggregate = (indices, restore) => indices.length ? Object.fromEntries(panelsFor(indices, restore).map((panel) =>
    [panel.cohort, score(panel, (episode) => byEpisode.get(episode))])) : null;
  const onlyFitted = folds.flatMap(({ fitted }, i) => fitted ? [i] : []);
  return { minTraining, cap, basis, restoreInTraining, markBuffer, folds, eligibleTestRounds: onlyFitted.length,
    onlyFitted: aggregate(onlyFitted, false), onlyFittedWithOneRestored: aggregate(onlyFitted, true),
    includingEarliestFallbacks: aggregate(folds.map((_, i) => i), false) };
}

function auditFundDelayWalk(funds) {
  return { scope: "retrospective_forward_split_fixed_rule_per_round_not_an_independent_prospective_trial",
    through: funds.through, calendars: funds.calendars,
    profiles: [2, 3].flatMap((minTraining) => [0, 0.1].flatMap((cap) =>
      [false, true].map((restoreInTraining) =>
        walkFundProfiles(funds.profiles, { minTraining, cap, basis: "tenBps", restoreInTraining })))) };
}

function auditEarlierCathayWalk(funds, older) {
  if (!older.laterTriggersEqual) throw new Error("Changing the existing evaluation triggers would confound the older training comparison");
  const earlierByPanel = { "common/cathay": older.cathay, "native/cathay": older.cathay };
  const trials = [2, 3].flatMap((minTraining) => [false, true].map((restoreInTraining) => {
    const setup = { minTraining, cap: 0.1, basis: "tenBps", restoreInTraining };
    return { withoutEarlier: walkFundProfiles(funds.profiles, setup),
      withEarlier: walkFundProfiles(funds.profiles, { ...setup, olderByPanel: earlierByPanel }) };
  }));
  return { scope: "retrospective_add_only_older_cathay_training_hold_test_rounds_fixed",
    through: funds.through, earlier: { from: older.from, through: older.through,
      reviews: older.cathay.map(({ episode, entries, stages, mark }) => ({ episode, entries, stages, mark })) },
    laterTriggersEqual: true, trials };
}

module.exports = { orderedFundFolds, walkFundProfiles, auditFundDelayWalk, auditEarlierCathayWalk };
