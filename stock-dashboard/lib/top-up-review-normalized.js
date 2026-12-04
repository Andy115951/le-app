const { attachNormalizedDrop, LOOKBACK, MULTIPLE } = require("./top-up-normalized-signal");

const mean = (xs) => xs.length ? xs.reduce((sum, value) => sum + value, 0) / xs.length : null;

function summarize(rows) {
  const episodes = new Map();
  for (const row of rows) {
    const group = episodes.get(row.episode) ?? [];
    group.push(row);
    episodes.set(row.episode, group);
  }
  const groups = [...episodes.values()];
  const oldEdge = ({ drop, edges }) => drop ? edges.fixedOne : 0;
  const newEdge = ({ normalizedDrop, edges }) => normalizedDrop ? edges.fixedOne : 0;
  const average = (score) => mean(groups.map((group) => mean(group.map(score))));
  const byEpisode = groups.map((group) => mean(group.map((row) => newEdge(row) - oldEdge(row))));
  const range = byEpisode.length > 1 ? byEpisode.map((_, i) => mean(byEpisode.filter((__, j) => j !== i))) : [];
  const blind = mean(groups.map((group) => mean(group.map(({ edges }) => edges.fixedOne)) *
    group.filter(({ normalizedDrop }) => normalizedDrop).length / group.length));
  const normalized = average(newEdge);
  return { reviews: rows.length, episodes: groups.length, fixed2Waits: rows.filter(({ drop }) => drop).length,
    normalizedWaits: rows.filter(({ normalizedDrop }) => normalizedDrop).length,
    addedWaitDates: rows.filter(({ drop, normalizedDrop }) => !drop && normalizedDrop).map(({ date }) => date),
    removedWaitDates: rows.filter(({ drop, normalizedDrop }) => drop && !normalizedDrop).map(({ date }) => date),
    fixed2ByEpisodePercent: average(oldEdge), normalizedByEpisodePercent: normalized,
    deltaVsFixed2Points: mean(byEpisode),
    sameCountWithinEpisodeBlindMeanPercent: blind, deltaVsBlindPoints: normalized === null ? null : normalized - blind,
    leaveOneEpisodeOutDeltaRangePoints: range.length ? [Math.min(...range), Math.max(...range)] : null };
}

function auditNormalizedReview(rows, market, events) {
  const marketDates = new Map(market.map(({ date }, i) => [date, i]));
  const priced = events.filter(({ status }) => status === "priced");
  const warm = priced.filter(({ index }) => marketDates.get(rows[index].priorCloseDate) > LOOKBACK);
  const normalized = attachNormalizedDrop(warm.map(({ index }) => rows[index]), market).map((row, i) => {
    const event = warm[i];
    if (row.priorCloseDate !== rows[event.index].priorCloseDate || (row.bucket === "drop") !== event.drop) {
      throw new Error("Volatility adjustment cannot change the earlier-close or fixed-drop baseline");
    }
    return { ...event, sigmaPercent: row.sigmaPercent, normalizedDrop: row.normalizedDrop, priorReturnPercent: row.previousReturnPercent };
  });
  const recent = normalized.filter(({ date }) => date >= "2015-01-01");
  return { scope: "paired_first_review_volatility_normalized_one_day_wait_no_refit", volatilitySessions: LOOKBACK, multiple: MULTIPLE,
    pricedBeforeWarmupFilter: priced.length, excludedForWarmup: priced.length - normalized.length,
    all: summarize(normalized), since2015: summarize(recent),
    since2015Without2020: summarize(recent.filter(({ episode }) => !episode.startsWith("2020-"))),
    reviews: normalized.map(({ index, ...row }) => row) };
}

module.exports = { auditNormalizedReview };
