const { replaySouthernSharedQueue } = require("./qdii-southern-shared-queue");
const { priceRoundReviewLags, summarizeRoundReviewLags } = require("./top-up-review-round-lags");
const { priceRoundAccess, summarizeRoundAccess } = require("./top-up-review-round-access");

const SIZES = [4000, 80000];
const ARMS = ["earliest", "fixedOne", "oneAfterDrop"];
const mean = (xs) => xs.length ? xs.reduce((sum, value) => sum + value, 0) / xs.length : null;

function priceEpisode(rows, events, protocol, budgetCents, includeRoundLags, includeRoundAccess) {
  const last = events.at(-1).index;
  const mark = last + protocol.waitSessions;
  const episode = events[0].episode;
  const reviews = events.map(({ level, date, index }) => ({ level, date, index }));
  const seenLevels = new Set(reviews.map(({ level }) => level));
  if (seenLevels.size !== reviews.length || reviews.length > 2 ||
      reviews.some(({ index, date, level }, i) => ![15, 20].includes(level) || rows[index]?.date !== date ||
        (i && index <= reviews[i - 1].index))) {
    throw new Error("A review round must have at most one ordered 15% and 20% deposit");
  }
  const base = { episode, reviews: reviews.map(({ index, ...row }) => row),
    within22Days: reviews.length === 2 && last - reviews[0].index <= protocol.waitSessions };
  if (!rows[mark]) return { ...base, status: "awaiting_joint_mark" };
  const resolveLag = (key, i) => Number(key === "fixedOne" || (key === "oneAfterDrop" && rows[reviews[i].index].bucket === "drop"));
  const result = replaySouthernSharedQueue({ rows: rows.slice(0, mark + 1), deposits: reviews, budgetCents, protocol,
    policies: ARMS, resolveLag, comparePairs: [["oneAfterDrop", "earliest"], ["oneAfterDrop", "fixedOne"]] });
  const roundLags = includeRoundLags || includeRoundAccess ? priceRoundReviewLags(rows, reviews, protocol, budgetCents, mark) : null;
  const roundAccess = includeRoundAccess ? priceRoundAccess(rows, reviews, protocol, budgetCents, mark) : null;
  if (roundLags?.status === "matched" && roundAccess?.scenarios[0].status === "matched" &&
      Object.entries(roundAccess.scenarios[0].locked).some(([key, { edgePercent }]) =>
        Math.abs(edgePercent - roundLags.paths[key].edgePercent) > 1e-8)) {
    throw new Error("The on-time access arm must match the locked round timing policy");
  }
  return { ...base, status: result.fullyMatched ? "matched" : "unmatched_principal",
    markDate: result.mark, principalCents: result.principalCents,
    dropWaits: reviews.filter((_, i) => resolveLag("oneAfterDrop", i)).length, policies: result.policies,
    changedSignalFillDaysVsEarliest: result.fillComparisons[0].changedFillDays,
    signalVsFixedOnePoints: result.fillComparisons[1].terminalDifferencePoints,
    ...(roundLags ? { roundLags } : {}), ...(roundAccess ? { roundAccess } : {}) };
}

function summarize(episodes) {
  const matched = episodes.filter(({ status }) => status === "matched");
  const two = matched.filter(({ reviews }) => reviews.length === 2);
  const isolated = mean(matched.map(({ policies }) => policies.oneAfterDrop.isolatedEdgePercent));
  const joint = mean(matched.map(({ policies }) => policies.oneAfterDrop.queuedEdgePercent));
  const affected = matched.filter(({ policies }) => ARMS.some((key) => policies[key].changedFillDays > 0));
  return { episodes: episodes.length, matchedEpisodes: matched.length, twoStageMatchedEpisodes: two.length,
    closeTwoStageMatchedEpisodes: two.filter(({ within22Days }) => within22Days).length,
    episodesWithQueueInteraction: affected.length,
    episodesWhereSignalChangedFills: matched.filter(({ changedSignalFillDaysVsEarliest }) => changedSignalFillDaysVsEarliest > 0).length,
    meanSignalVsEarliestJointPercent: joint, meanSignalVsEarliestIsolatedPercent: isolated,
    meanSignalVsFixedOnePoints: mean(matched.map(({ signalVsFixedOnePoints }) => signalVsFixedOnePoints)),
    jointMinusIsolatedPoints: joint === null ? null : joint - isolated };
}

function auditJointReview(rows, reviews, protocol, includeRoundLags = false, includeRoundAccess = false) {
  const byEpisode = new Map();
  for (const row of reviews) {
    if (!byEpisode.has(row.episode)) byEpisode.set(row.episode, []);
    byEpisode.get(row.episode).push(row);
  }
  const indexed = rows.map((row, index) => ({ ...row, index }));
  const sizes = Object.fromEntries(SIZES.map((budgetCents) => {
    // These are hypothetical equal deposits at each already-defined review, not a policy to increase the budget.
    const cases = [...byEpisode.values()].map((events) =>
      priceEpisode(indexed, events, protocol, budgetCents, includeRoundLags, includeRoundAccess));
    const recent = cases.filter(({ reviews }) => reviews[0].date >= "2015-01-01");
    const without2020 = recent.filter(({ episode }) => !episode.startsWith("2020-"));
    return [budgetCents, { all: summarize(cases), since2015: summarize(recent),
      since2015Without2020: summarize(without2020), episodes: cases,
      ...(includeRoundLags || includeRoundAccess ? { roundLags: {
        all: summarizeRoundReviewLags(cases), since2015: summarizeRoundReviewLags(recent),
        since2015Without2020: summarizeRoundReviewLags(without2020) } } : {}),
      ...(includeRoundAccess ? { roundAccess: { all: summarizeRoundAccess(cases), since2015: summarizeRoundAccess(recent),
        since2015Without2020: summarizeRoundAccess(without2020) } } : {}) }];
  }));
  return { scope: "hypothetical_equal_review_deposits_shared_within_episode_not_monthly_or_real_orders", sizes };
}

module.exports = { auditJointReview };
