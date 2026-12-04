const { scanDrawdown } = require("./top-up-trend-study");
const { fillTrace } = require("./top-up-burst-study");

const LIMITS = { depthPoints: 3, dropPoints: 1.5, distanceDealingDays: 45 };
const mean = (xs) => xs.length ? xs.reduce((sum, value) => sum + value, 0) / xs.length : null;

function pairReviewPlacebos(reviews, candidates) {
  return reviews.map((review) => {
    const coverage = { eligibleNearby: 0, similarDepth: 0, similarDepthAndDrop: 0 };
    const matching = candidates.flatMap((control) => {
      const temporal = Math.abs(control.index - review.index);
      const depth = Math.abs(control.depth - review.depth);
      const drop = Math.abs(control.dailyDrop - review.dailyDrop);
      const overlap = control.firstChange <= review.lastChange && review.firstChange <= control.lastChange;
      if (control.episode !== review.episode || control.priorCloseDate === review.priorCloseDate || overlap ||
          temporal < 2 || temporal > LIMITS.distanceDealingDays) return [];
      coverage.eligibleNearby++;
      if (depth > LIMITS.depthPoints) return [];
      coverage.similarDepth++;
      if (drop > LIMITS.dropPoints) return [];
      coverage.similarDepthAndDrop++;
      return [{ control, distance: depth / LIMITS.depthPoints + drop / LIMITS.dropPoints, temporal }];
    }).sort((a, b) => a.distance - b.distance || a.temporal - b.temporal || a.control.index - b.control.index);
    const nearest = (predicate) => matching.find(({ control }) => predicate(control.index))?.control ?? null;
    return { review, closest: nearest(() => true), before: nearest((i) => i < review.index), after: nearest((i) => i > review.index), coverage };
  });
}

function summarize(pairs, name) {
  const matched = pairs.filter((row) => row[name]);
  const byEpisode = new Map();
  for (const row of matched) {
    const key = row.review.episode;
    if (!byEpisode.has(key)) byEpisode.set(key, []);
    byEpisode.get(key).push(row);
  }
  const average = (group, score) => mean([...group.values()].map((rows) => mean(rows.map(score))));
  const score = (row) => row.review.edge - row[name].edge;
  const without2020 = new Map([...byEpisode].filter(([episode]) => !episode.startsWith("2020-")));
  return { matchedReviews: matched.length, matchedEpisodes: byEpisode.size,
    distinctControlDates: new Set(matched.map((row) => row[name].date)).size,
    reviewMeanByEpisodePercent: average(byEpisode, ({ review }) => review.edge),
    controlMeanByEpisodePercent: average(byEpisode, (row) => row[name].edge),
    differenceByEpisodePoints: average(byEpisode, score), without2020DifferenceByEpisodePoints: average(without2020, score) };
}

function buildReviewPlacebo(rows, market, reviews, protocol, peakMode) {
  const states = new Map(scanDrawdown(market, peakMode).filter(Boolean).map((row) => [row.date, row]));
  const reviewDays = new Set(reviews.map(({ date }) => date));
  const viableReviews = reviews.filter(({ drop, status }) => drop && status === "priced");
  const price = (index) => {
    const row = rows[index], state = states.get(row.priorCloseDate);
    const mark = index + protocol.waitSessions;
    if (row.bucket !== "drop" || !state?.episode || !rows[mark]) return null;
    if (row.priorCloseDate >= row.date || !Number.isFinite(row.previousReturnPercent)) throw new Error("Placebo features must be known before dealing");
    const plan = rows.slice(index, mark + 1).map((day, i) => ({ ...day, i, deposit: i === 0 }));
    const [first, one] = [0, 1].map((lag) => fillTrace(plan, protocol.budgetCents, protocol, [lag]));
    if ([first, one].some(({ invested }) => invested !== protocol.budgetCents)) return null;
    const changes = one.amounts.flatMap((amount, i) => amount !== first.amounts[i] ? [index + i] : []);
    if (!changes.length) return null;
    return { date: row.date, index, priorCloseDate: row.priorCloseDate, episode: state.episode, depth: state.depth,
      dailyDrop: -row.previousReturnPercent, firstChange: changes[0], lastChange: changes.at(-1),
      edge: (one.markedFundCents / first.markedFundCents - 1) * 100 };
  };
  const triggers = viableReviews.flatMap((review) => {
    const row = price(review.index);
    if (!row || row.episode !== review.episode) return [];
    if (Math.abs(row.edge - review.edges.oneAfterDrop) > 1e-8) throw new Error("Placebo replay must reproduce the original review payoff");
    return [row];
  });
  const focus = new Set(triggers.map(({ episode }) => episode));
  const candidates = rows.flatMap(({ date, priorCloseDate }, i) => {
    const state = states.get(priorCloseDate);
    const row = !reviewDays.has(date) && focus.has(state?.episode) ? price(i) : null;
    return row ? [row] : [];
  });
  const pairs = pairReviewPlacebos(triggers, candidates);
  const describe = (rows) => Object.fromEntries(["closest", "before", "after"].map((key) => [key, summarize(rows, key)]));
  return { scope: "retrospective_same_episode_matched_nonreview_shocks_not_a_trade_rule",
    matchingCalipers: LIMITS, matureDropReviews: viableReviews.length, eligibleTriggers: triggers.length,
    all: describe(pairs), since2015: describe(pairs.filter(({ review }) => review.date >= "2015-01-01")), pairs };
}

module.exports = { buildReviewPlacebo, pairReviewPlacebos };
