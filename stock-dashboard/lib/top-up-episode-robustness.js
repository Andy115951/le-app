const { buildTopUpTrendStudy } = require("./top-up-trend-study");

const CONTRASTS = Object.freeze({
  fixedDelay: ["fixedDelay", "immediate"],
  trendDelay: ["trendDelay", "immediate"],
  fixedSplit: ["fixedSplit", "immediate"],
  trendSplit: ["trendSplit", "immediate"],
  trendVsFixedDelay: ["trendDelay", "fixedDelay"],
  trendVsFixedSplit: ["trendSplit", "fixedSplit"]
});
const avg = (rows) => rows.length ? rows.reduce((sum, n) => sum + n, 0) / rows.length : null;
const rounded = (x) => x === null ? null : Number(x.toFixed(4)) + 0;
const sign = (x) => Math.abs(x) <= 0.0001 ? 0 : Math.sign(x);

function groupOverlappingEpisodes(reviews) {
  const byEpisode = new Map();
  for (const review of reviews) {
    if (!byEpisode.has(review.episode)) byEpisode.set(review.episode, { from: review.episode, through: review.exitDate, reviews: [] });
    const span = byEpisode.get(review.episode);
    if (review.exitDate > span.through) span.through = review.exitDate;
    span.reviews.push(review);
  }
  const blocks = [];
  for (const span of [...byEpisode.values()].sort((a, b) => a.from.localeCompare(b.from))) {
    const block = blocks.at(-1);
    // Shared endpoints and transitive overlaps belong to the same block.
    if (!block || span.from > block.through) {
      blocks.push({ from: span.from, through: span.through, episodes: [span] });
    } else {
      if (span.through > block.through) block.through = span.through;
      block.episodes.push(span);
    }
  }
  return blocks;
}

function summarizeContrasts(blocks) {
  return Object.fromEntries(Object.entries(CONTRASTS).map(([key, [candidate, reference]]) => {
    const differences = (metric) => blocks.map(({ episodes }) => avg(episodes.map(({ reviews }) =>
      avg(reviews.map(({ policies }) => policies[candidate][metric] - policies[reference][metric])))));
    const returns = differences("returnPercent");
    const losses = differences("worstFromFundingPercent");
    const mean = avg(returns);
    const omitted = returns.length < 2 ? [] : returns.map((_, i) => ({
      omittedFrom: blocks[i].from,
      omittedThrough: blocks[i].through,
      mean: avg(returns.filter((_, j) => i !== j))
    }));
    const extrema = [...omitted].sort((a, b) => a.mean - b.mean);
    const showOmission = (row) => row ? { ...row, mean: rounded(row.mean) } : null;
    return [key, {
      reference,
      meanReturnDeltaPoints: rounded(mean),
      meanWorstLossDeltaPoints: rounded(avg(losses)),
      positiveBlocks: returns.filter((value) => sign(value) > 0).length,
      negativeBlocks: returns.filter((value) => sign(value) < 0).length,
      blocksWithBothImproved: returns.filter((value, i) => sign(value) > 0 && sign(losses[i]) > 0).length,
      blockReturnDeltaPoints: returns.map(rounded),
      worstLeaveOneBlockOut: showOmission(extrema[0]),
      bestLeaveOneBlockOut: showOmission(extrema.at(-1)),
      directionReversesOnOmission: omitted.length && sign(mean) ?
        omitted.some((row) => sign(row.mean) === -sign(mean)) : null
    }];
  }));
}

function buildTopUpEpisodeRobustness(input) {
  const study = buildTopUpTrendStudy(input);
  return {
    version: "top-up-episode-robustness-v1",
    scope: "retrospective_earmarked_extra_cash_only",
    coverage: study.coverage,
    rule: study.rule,
    horizons: study.horizons.map(({ holdingSessions, holdoutReviews, holdout }) => {
      const blocks = groupOverlappingEpisodes(holdoutReviews);
      return {
        holdingSessions,
        reviews: holdout.reviews,
        episodes: holdout.episodes,
        blocks: blocks.map(({ from, through, episodes }) => ({
          from, through, episodeStarts: episodes.map((episode) => episode.from),
          reviews: episodes.reduce((total, episode) => total + episode.reviews.length, 0)
        })),
        contrasts: summarizeContrasts(blocks)
      };
    })
  };
}

module.exports = { buildTopUpEpisodeRobustness, groupOverlappingEpisodes, summarizeContrasts };
