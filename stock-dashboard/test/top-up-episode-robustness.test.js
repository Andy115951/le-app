const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpEpisodeRobustness, groupOverlappingEpisodes, summarizeContrasts } =
  require("../lib/top-up-episode-robustness");

test("episode spans keep both reviews together and merge transitive overlaps and shared endpoints", () => {
  const review = (episode, exitDate) => ({ episode, exitDate });
  const blocks = groupOverlappingEpisodes([
    review("2030-03-03", "2030-04-07"),
    review("2030-02-02", "2030-02-09"),
    review("2030-01-01", "2030-01-04"),
    review("2030-02-02", "2030-03-03"),
    review("2030-01-01", "2030-02-05"),
    review("2030-04-08", "2030-05-01")
  ]);
  assert.deepEqual(blocks.map(({ from, through, episodes }) => [from, through, episodes.map((row) => row.reviews.length)]), [
    ["2030-01-01", "2030-04-07", [2, 2, 1]],
    ["2030-04-08", "2030-05-01", [1]]
  ]);
});

const metrics = (returnPercent, worstFromFundingPercent) => ({ returnPercent, worstFromFundingPercent });
const score = (trend, fixed, loss = -8) => ({ policies: {
  immediate: metrics(10, -10), fixedDelay: metrics(fixed, -8), trendDelay: metrics(trend, loss),
  fixedSplit: metrics(fixed, -8), trendSplit: metrics(trend, loss)
} });
const block = (from, ...episodes) => ({ from, through: from, episodes: episodes.map((reviews) => ({ reviews })) });

test("aggregation gives reviews equal weight within episodes and overlapping blocks equal weight overall", () => {
  const blocks = [
    block("2030-01-01", [score(22, 9), score(18, 9)], [score(14, 9)]),
    block("2032-01-01", [score(4, 5, -11)])
  ];
  const result = summarizeContrasts(blocks);
  const immediate = result.trendDelay;
  assert.deepEqual(immediate.blockReturnDeltaPoints, [7, -6]);
  assert.equal(immediate.meanReturnDeltaPoints, 0.5);
  assert.equal(immediate.meanWorstLossDeltaPoints, 0.5);
  assert.equal(immediate.positiveBlocks, 1);
  assert.equal(immediate.negativeBlocks, 1);
  assert.equal(immediate.blocksWithBothImproved, 1);
  assert.deepEqual(immediate.worstLeaveOneBlockOut, { omittedFrom: "2030-01-01", omittedThrough: "2030-01-01", mean: -6 });
  assert.equal(immediate.bestLeaveOneBlockOut.mean, 7);
  assert.equal(immediate.directionReversesOnOmission, true);
  assert.equal(result.trendVsFixedDelay.reference, "fixedDelay");
  assert.deepEqual(result.trendVsFixedDelay.blockReturnDeltaPoints, [8, -1]);
});

test("empty and single-block samples cannot claim stability to omission", () => {
  assert.equal(summarizeContrasts([]).fixedSplit.meanReturnDeltaPoints, null);
  const result = summarizeContrasts([block("2030-01-01", [score(4, 5)])]).fixedSplit;
  assert.equal(result.meanReturnDeltaPoints, -5);
  assert.equal(result.worstLeaveOneBlockOut, null);
  assert.equal(result.directionReversesOnOmission, null);
});

test("end-to-end only mature post-development reviews enter overlap groups", () => {
  const sessions = Array.from({ length: 1300 }, (_, i) => ({
    date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100
  }));
  for (const i of [300, 500, 700, 1100]) sessions[i].adjustedClose = 78;
  const report = buildTopUpEpisodeRobustness({ sessions, developmentStart: sessions[260].date,
    testStart: sessions[350].date, confirmationStart: sessions[600].date, signalEnd: sessions[1110].date,
    evaluationEnd: sessions[1200].date });
  assert.deepEqual(report.horizons.map(({ reviews, episodes, blocks }) => [reviews, episodes, blocks.length]),
    [[2, 2, 2], [2, 2, 1]]);
  assert.deepEqual(report.horizons[1].blocks[0].episodeStarts, [sessions[500].date, sessions[700].date]);
  assert.equal(report.horizons[1].contrasts.fixedDelay.worstLeaveOneBlockOut, null);
});
