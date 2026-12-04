const { scanDrawdown } = require("./top-up-trend-study");
const { bandFor } = require("./top-up-entry-risk");

const EPS = 1e-8;
const BANDS = ["under10", "10to15", "15to20", "atLeast20"];
const sum = (rows) => rows.reduce((total, x) => total + x, 0);
const mean = (rows) => rows.length ? sum(rows) / rows.length : null;

function lockedDepthAtArrival(market) {
  const states = new Map(scanDrawdown(market, "rolling252").filter(Boolean).map((row) => [row.date, row]));
  return ({ date, priorCloseDate }) => {
    const state = states.get(priorCloseDate);
    if (!state || priorCloseDate >= date) throw new Error("Drawdown labels require a fully warmed-up close before the deposit");
    return { band: state.episode ? bandFor(state.depth) : "under10", episode: state.episode };
  };
}

function attributeShortDrawdowns(matrix, labels, policies) {
  const { lots, score } = matrix;
  if (labels.length !== lots.length || labels.some(({ band, episode }) => !BANDS.includes(band) || (band !== "under10" && !episode))) {
    throw new Error("Each lot needs a prior-close drawdown band and any deep drawdown's episode");
  }
  const cells = Object.fromEntries(BANDS.map((band) => [band, labels.flatMap((row, i) => row.band === band ? [i] : [])]));
  const groups = { ...cells, atLeast10: [...cells["10to15"], ...cells["15to20"], ...cells.atLeast20] };
  const price = (indices, lags) => {
    if (!indices.length) return { waits: 0, sleeveEdgePercent: 0, conditionalEdgePercent: null, meanEpisodeEdgePercent: null,
      worstNeutralizeOneEpisodePercent: null };
    const include = new Set(indices);
    const change = (i) => lots[i].values[lags[i]] - lots[i].values[0];
    const baseline = (selected) => sum(selected.map((i) => lots[i].values[0]));
    const total = sum(indices.map(change));
    const base = baseline(indices);
    const episodes = new Map();
    for (const i of indices) {
      const { episode, band } = labels[i];
      if (band === "under10") continue;
      if (!episodes.has(episode)) episodes.set(episode, []);
      episodes.get(episode).push(i);
    }
    const byEpisode = [...episodes.values()].map((xs) => ({ change: sum(xs.map(change)), baseline: baseline(xs) }));
    const result = score(lags.map((lag, i) => include.has(i) ? lag : 0));
    return { waits: result.waits, sleeveEdgePercent: result.edgeVsEarliestPercent, conditionalEdgePercent: total / base * 100,
      meanEpisodeEdgePercent: mean(byEpisode.map((row) => row.change / row.baseline * 100)),
      worstNeutralizeOneEpisodePercent: byEpisode.length > 1 ? Math.min(...byEpisode.map((row) => (total - row.change) / base * 100)) : null };
  };
  const report = Object.fromEntries(Object.entries(groups).map(([group, indices]) => {
    const episodes = [...new Set(indices.flatMap((i) => labels[i].band === "under10" ? [] : [labels[i].episode]))].sort();
    return [group, { lots: indices.length, episodes, policies: Object.fromEntries(Object.entries(policies).map(([key, lags]) =>
      [key, price(indices, lags)])) }];
  }));
  for (const [key, lags] of Object.entries(policies)) {
    const total = sum(BANDS.map((band) => report[band].policies[key].sleeveEdgePercent));
    if (Math.abs(total - score(lags).edgeVsEarliestPercent) > EPS) throw new Error("Drawdown bands must reconcile to the same shared queue");
  }
  return report;
}

module.exports = { attributeShortDrawdowns, lockedDepthAtArrival };
