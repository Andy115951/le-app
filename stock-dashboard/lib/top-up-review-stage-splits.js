const FRACTIONS = [25, 50, 75, 100], EPS = 1e-8;
const HURDLES = ["timelyPercent", "weakestPercent", "weakestLeaveOneRoundOutPercent"];
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

function makeStageSplitMenu(stageMenu) {
  return stageMenu.flatMap((rule) =>
    (rule.shallow ? FRACTIONS : [0]).flatMap((shallow) =>
      (rule.deep ? FRACTIONS : [0]).map((deep) => ({
        ...rule, id: `${rule.id}:${shallow}:${deep}`, reserve: { 15: shallow, 20: deep }, legacyId: rule.id
      }))
    )).sort((a, b) => a.reserve[15] + a.reserve[20] - b.reserve[15] - b.reserve[20]);
}

function score(cases, rule) {
  if (!cases.length) return null;
  const picks = cases.map(({ choices }) => choices[rule.id]);
  const timely = picks.map((outcome) => outcome.timely), weakest = picks.map((outcome) => outcome.weakest);
  const worst = mean(weakest);
  return { episodes: cases.length, timelyPercent: mean(timely), weakestPercent: worst,
    weakestLeaveOneRoundOutPercent: cases.length > 1 ?
      (worst * cases.length - Math.max(...weakest)) / (cases.length - 1) : null,
    positiveUnderAllAccessScenarios: weakest.filter((v) => v > EPS).length };
}

function chooseStageSplit(menu, groups, hurdle, minimum = 1) {
  if (!groups.length || groups.some((group) => group.length <
    Math.max(minimum, hurdle === "weakestLeaveOneRoundOutPercent" ? 2 : 1))) return null;
  return menu.reduce((best, candidate) => {
    const edgePercent = Math.min(...groups.map((group) => score(group, candidate)[hurdle]));
    return !best || edgePercent > best.edgePercent + EPS ? { rule: candidate, edgePercent } : best;
  }, null);
}

function checkLegacy(menu, current, reference, reservePercent) {
  const old = new Map(reference.filter(({ status }) => status === "matched").map((row) => [row.episode, row]));
  const fixed = menu.filter(({ reserve }) => Object.values(reserve).every((v) => v === 0 || v === reservePercent));
  for (const round of current) {
    if (round.status !== "matched") continue;
    const original = old.get(round.episode);
    if (!original || round.lanes.length !== original.lanes.length || round.lanes.some((lane, i) =>
      fixed.some(({ id, legacyId }) => !Number.isFinite(original.lanes[i][legacyId]) ||
        Math.abs(lane[id] - original.lanes[i][legacyId]) > EPS))) {
      throw new Error("Expanded splits must reproduce the original fraction on every matched access lane");
    }
  }
}

function auditStageSplitMenu(menu, training, holdouts, legacy, reservePercent) {
  checkLegacy(menu, training, legacy.training, reservePercent);
  for (const [name, rounds] of Object.entries(holdouts)) checkLegacy(menu, rounds, legacy.holdouts[name], reservePercent);
  const matched = (rows) => rows.filter(({ status }) => status === "matched");
  const exclusions = (rows) => rows.filter(({ status }) => status !== "matched").map(({ episode, status }) => ({ episode, status }));
  const selected = Object.fromEntries(HURDLES.map((hurdle) => [hurdle, chooseStageSplit(menu, [matched(training)], hurdle, 4)]));
  const all = Object.values(holdouts).map(matched);
  const outsideSouthern = Object.entries(holdouts).filter(([name]) => name !== "southern").map(([, rounds]) => matched(rounds));
  return { scope: "historical_deterministic_stage_splits_shared_cash_queue", candidateCount: menu.length,
    candidateReservePercents: FRACTIONS, matchedTraining: matched(training).length,
    excludedTraining: exclusions(training), selected,
    holdouts: Object.fromEntries(Object.entries(holdouts).map(([name, rounds]) => [name, {
      matchedEpisodes: matched(rounds).length, excluded: exclusions(rounds),
      frozen: Object.fromEntries(Object.entries(selected).map(([hurdle, choice]) =>
        [hurdle, choice ? score(matched(rounds), choice.rule) : null]))
    }])),
    hindsight: { allWeakest: chooseStageSplit(menu, all, "weakestPercent"),
      outsideSouthernWeakest: chooseStageSplit(menu, outsideSouthern, "weakestPercent"),
      outsideSouthernOmitOne: chooseStageSplit(menu, outsideSouthern, "weakestLeaveOneRoundOutPercent") } };
}

module.exports = { makeStageSplitMenu, auditStageSplitMenu, chooseStageSplit };
