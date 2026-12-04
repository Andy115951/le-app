const { makePanels, chooseFrontier, BUDGETS } = require("./top-up-review-stage-terminal-frontier");

const BASE = "fixed:0:0", EPS = 1e-8, INDEX_MIN = 4, NAV_MIN = 3;
const identity = ({ episode, reviewIdentity }) => JSON.stringify([episode, reviewIdentity]);
const mean = (xs) => xs.length ? xs.reduce((sum, v) => sum + v, 0) / xs.length : null;
const restored = (xs) => xs.length ? mean(xs) - Math.max(0, ...xs) / xs.length : null;
const modes = ["indexOnly", "indexAndNav"];
const paths = ["shared", "byFirstStage"];

function walkTerminalFrontier(training, later, keys) {
  if (!later.ndxCapped || !later.cathayCapped) throw new Error("Terminal walk needs capped index and fund panels");
  const index = [...training, ...later.ndxCapped];
  const fund = later.cathayCapped;
  for (const row of [...index, ...Object.values(later).flat()]) {
    if (!(row.firstTrigger && row.mark && row.firstTrigger < row.mark && row.reviewIdentity)) {
      throw new Error("A walk-forward review needs a dated trigger, identity, and later common mark");
    }
  }
  const cache = new Map();
  const datedFit = (round) => {
    const stamp = JSON.stringify([round.firstTrigger, round.episode]);
    if (cache.has(stamp)) return cache.get(stamp);
    const past = ({ mark, episode }) => mark < round.firstTrigger && episode !== round.episode;
    const idx = index.filter(past);
    const identities = new Set(idx.map(identity));
    const nav = fund.filter((row) => past(row) && identities.has(identity(row)));
    const matched = { indexOnly: { index: idx }, indexAndNav: { index: idx, fund: nav } };
    const fits = Object.fromEntries(modes.map((mode) => {
      if (idx.length < INDEX_MIN || (mode === "indexAndNav" && nav.length < NAV_MIN)) return [mode, null];
      const trainingPanels = makePanels(matched[mode], keys);
      return [mode, Object.fromEntries(paths.map((path) =>
        [path, chooseFrontier(trainingPanels, keys, true, path === "byFirstStage").points]))];
    }));
    const latest = (rows) => rows.map(({ mark }) => mark).sort().at(-1) ?? null;
    const result = { indexRounds: idx.length, pairedFundRounds: nav.length,
      latestIndexMark: latest(idx), latestFundMark: latest(nav), fits };
    cache.set(stamp, result);
    return result;
  };

  function reprice(round, info, mode, path) {
    return BUDGETS.map((maximumWeakestLossPercent, i) => {
      const fit = info.fits[mode]?.[path]?.[i];
      const selected = (round.initialStage === 15 ? fit?.rule15 : fit?.rule20) ?? BASE;
      const edges = round.lanes.map((lane) => lane[selected]);
      if (!edges.length || edges.some((n) => !Number.isFinite(n))) throw new Error("Missing walk-forward payoff lane");
      return { maximumWeakestLossPercent, selected, trained: Boolean(fit),
        timely: edges[0], weakest: Math.min(...edges) };
    });
  }

  return { scope: "dated_expanding_terminal_frontier_historical_not_prospective",
    minimumIndexRounds: INDEX_MIN, minimumPairedFundRounds: NAV_MIN,
    holdouts: Object.fromEntries(Object.entries(later).map(([name, rounds]) => {
      const inventory = rounds.map((round) => [round, datedFit(round)]);
      const results = Object.fromEntries(modes.map((mode) => [mode, Object.fromEntries(paths.map((path) => {
        const chosen = inventory.map(([round, info]) => ({ episode: round.episode, trigger: round.firstTrigger,
          indexRounds: info.indexRounds, pairedFundRounds: info.pairedFundRounds, latestIndexMark: info.latestIndexMark,
          latestFundMark: info.latestFundMark, points: reprice(round, info, mode, path) }));
        return [path, { budgets: BUDGETS.map((maximumWeakestLossPercent, n) => {
          const rows = chosen.map(({ points }) => points[n]);
          const timely = rows.map((x) => x.timely), weakest = rows.map((x) => x.weakest);
          const weakestRestored = restored(weakest);
          return { maximumWeakestLossPercent, trainedRounds: rows.filter((x) => x.trained).length,
            waitingSelections: rows.filter((x) => x.selected !== BASE).length,
            meanTimelyPercent: mean(timely), meanWeakestPercent: mean(weakest),
            timelyWithBestRevertedPercent: restored(timely), weakestWithBestRevertedPercent: weakestRestored,
            respectsRestoredLossBudget: weakestRestored === null ? null : weakestRestored >= -maximumWeakestLossPercent - EPS };
        }), rounds: chosen }];
      }))]));
      return [name, results];
    })) };
}

module.exports = { walkTerminalFrontier };
