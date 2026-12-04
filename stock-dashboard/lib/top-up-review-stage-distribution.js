const EPS = 1e-8;
const HURDLES = [0, 0.10];

function outcome(values, hurdle) {
  if (!values.length) return null;
  const n = values.length;
  const total = values.reduce((sum, v) => sum + v, 0);
  const wins = values.filter((v) => v > hurdle + EPS).length;
  const losses = values.filter((v) => v < -hurdle - EPS).length;
  return { rounds: n, wins, losses, ties: n - wins - losses, winFraction: wins / n,
    meanPercent: total / n, worstRoundPercent: Math.min(...values),
    meanWithOneRestoredPercent: (total - Math.max(0, ...values)) / n };
}

const majority = ({ wins, rounds }) => wins * 2 > rounds;
const holdsCapitalGuard = ({ meanWithOneRestoredPercent }) => meanWithOneRestoredPercent >= -EPS;

function rank(menu, panels, hurdle, guard = () => true) {
  if (!Object.values(panels).length || Object.values(panels).some((rows) => !rows.length)) return null;
  let best = null;
  for (const rule of menu) {
    const byPanel = Object.fromEntries(Object.entries(panels).map(([key, rows]) =>
      [key, outcome(rows.map((row) => row.choices[rule.id].weakest), hurdle)]));
    const scores = Object.values(byPanel);
    if (!scores.every(guard)) continue;
    const winFloor = Math.min(...scores.map(({ winFraction }) => winFraction));
    const restoredMeanFloor = Math.min(...scores.map(({ meanWithOneRestoredPercent }) => meanWithOneRestoredPercent));
    if (!best || winFloor > best.winFloor + EPS ||
        (Math.abs(winFloor - best.winFloor) <= EPS && restoredMeanFloor > best.restoredMeanFloor + EPS)) {
      best = { rule: rule.id, winFloor, restoredMeanFloor, byPanel };
    }
  }
  return best;
}

const makeOracle = (menu, rounds, hurdle) => {
  if (!rounds.length) return null;
  // Choose after seeing the round, but require that same rule to handle each access scenario.
  const edges = rounds.map(({ episode, choices }) => ({
    episode, edgePercent: Math.max(...menu.map(({ id }) => choices[id].weakest))
  }));
  return { ...outcome(edges.map(({ edgePercent }) => edgePercent), hurdle), edges };
};

function auditStageDistribution(menu, training, holdouts) {
  const matched = (rows) => rows.filter(({ status }) => status === "matched");
  const train = matched(training);
  const later = Object.fromEntries(Object.entries(holdouts).map(([key, rows]) => [key, matched(rows)]));
  // A one-round panel can stress a frozen rule, not estimate a majority of rounds.
  const broad = Object.fromEntries(Object.entries(later).filter(([, rows]) => rows.length >= 4));
  const candidates = (hurdle) => {
    const fit = train.length >= 4 ? rank(menu, { training: train }, hurdle, holdsCapitalGuard) : null;
    const qualified = fit && majority(fit.byPanel.training);
    const frozen = qualified ? fit.rule : menu[0].id;
    return { hurdlePercent: hurdle, fit, frozenRule: frozen, trainingPassedMajority: Boolean(qualified),
      panels: Object.fromEntries(Object.entries(later).map(([key, rounds]) => [key, {
        frozen: outcome(rounds.map((row) => row.choices[frozen].weakest), hurdle),
        mostWins: rank(menu, { [key]: rounds }, hurdle),
        mostWinsUnderGuard: rank(menu, { [key]: rounds }, hurdle, holdsCapitalGuard),
        oracle: makeOracle(menu, rounds, hurdle)
      }])),
      hindsightPanels: Object.keys(broad),
      hindsightMostWins: rank(menu, broad, hurdle),
      hindsightMostWinsUnderGuard: rank(menu, broad, hurdle, holdsCapitalGuard) };
  };
  return { scope: "worst_access_round_frequency_not_independent_holdout", trainingRounds: train.length,
    hurdles: HURDLES.map(candidates) };
}

module.exports = { outcome, auditStageDistribution };
