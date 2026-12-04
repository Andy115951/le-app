const HIGH = 90;
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

function summarize(rows) {
  const episodeMap = new Map();
  for (const row of rows) {
    if (!episodeMap.has(row.episode)) episodeMap.set(row.episode, []);
    episodeMap.get(row.episode).push(row);
  }
  const episodes = [...episodeMap.values()];
  const eligible = rows.filter(({ drop }) => drop);
  const ungated = ({ edges }) => edges.oneAfterDrop;
  const equalEpisode = (score) => mean(episodes.map((cases) => mean(cases.map(score))));
  const ungatedMean = equalEpisode(ungated);
  const rule = (i) => {
    const high = ({ drop, ranks }) => drop && ranks[i] >= HIGH;
    const kept = rows.filter(high);
    const removed = eligible.filter((row) => !high(row));
    const delta = (row) => high(row) ? 0 : -ungated(row);
    const gated = equalEpisode((row) => high(row) ? ungated(row) : 0);
    const sameCountBlind = mean(episodes.map((cases) => {
      const drops = cases.filter(({ drop }) => drop).length;
      return drops ? mean(cases.map(ungated)) * cases.filter(high).length / drops : 0;
    }));
    const differenceByEpisode = episodes.map((cases) => mean(cases.map(delta)));
    const mixed = episodes.filter((cases) => cases.some(high) && cases.some((row) => row.drop && !high(row))).length;
    return { retainedDropReviews: kept.length, suppressedDropReviews: removed.length, episodesWithBothDropGroups: mixed,
      meanByEpisodePercent: gated, deltaVsUngatedPoints: equalEpisode(delta),
      sameCountWithinEpisodeBlindMeanPercent: sameCountBlind,
      deltaVsSameCountBlindPoints: gated === null ? null : gated - sameCountBlind,
      worstOmitEpisodeDeltaVsUngatedPoints: differenceByEpisode.length > 1 ?
        (differenceByEpisode.reduce((sum, v) => sum + v, 0) - Math.max(...differenceByEpisode)) / (differenceByEpisode.length - 1) : null,
      retainedDates: kept.map(({ date }) => date), suppressedDates: removed.map(({ date }) => date) };
  };
  return { matchedReviews: rows.length, matchedEpisodes: episodes.length, ungatedDropReviews: eligible.length,
    ungatedMeanByEpisodePercent: ungatedMean, conservativeLag1: rule(0), sensitivityLag0: rule(1) };
}

function auditReviewVxn(reviews, byDate) {
  const priced = reviews.filter(({ status }) => status === "priced");
  const observed = priced.map((row) => ({ ...row, ranks: byDate.get(row.date) ?? [null, null] }));
  const covered = observed.filter(({ ranks }) => ranks.length === 2 &&
    ranks.every((rank) => Number.isFinite(rank) && rank >= 0 && rank <= 100));
  const recent = covered.filter(({ date }) => date >= "2015-01-01");
  return { scope: "paired_first_review_drop_gate_and_equal_frequency_blind_control_not_forward", highPercentile: HIGH,
    pricedBeforeFilter: priced.length, missingEitherLag: priced.length - covered.length,
    missingDates: observed.filter((row) => !covered.includes(row)).map(({ date }) => date),
    all: summarize(covered), since2015: summarize(recent), since2015Without2020: summarize(recent.filter(({ episode }) => !episode.startsWith("2020-"))),
    matchedRanks: covered.map(({ date, level, episode, ranks, drop }) => ({ date, level, episode, ranks, drop })) };
}

module.exports = { auditReviewVxn };
