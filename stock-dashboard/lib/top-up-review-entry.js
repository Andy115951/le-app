const { firstReviewSignals } = require("./top-up-trend-study");
const { fillTrace } = require("./top-up-burst-study");
const { isDate } = require("./drawdown-vxn-study");
const { buildReviewCutoffSensitivity } = require("./top-up-review-cutoff");
const { auditReviewVxn } = require("./top-up-review-vxn");
const { vxnRankMap } = require("./top-up-vxn-five-day");
const { buildReviewPlacebo } = require("./top-up-review-placebo");
const { auditReviewRisk } = require("./top-up-review-risk");
const { auditNormalizedReview } = require("./top-up-review-normalized");
const { auditJointReview } = require("./top-up-review-joint");
const { auditReviewNqBounds } = require("./top-up-review-nq-bound");
const { auditReviewContinuation } = require("./top-up-review-confirmed");

const LAGS = [0, 1, 3, 5], EPS = 1e-8;
const VXN_COVERAGE_FROM = "2005-01-01";
const mean = (xs) => xs.length ? xs.reduce((sum, value) => sum + value, 0) / xs.length : null;

function alignReviewEntries(rows, market, peakMode) {
  return alignReviewSignals(rows, firstReviewSignals(market, peakMode));
}

function alignReviewSignals(rows, signals) {
  let cursor = 0;
  return rows.flatMap(({ date }, index) => {
    const from = cursor;
    while (signals[cursor]?.date < date) cursor++;
    if (from === cursor || !index) return [];
    const known = signals.slice(from, cursor);
    const trigger = known.reduce((best, item) => item.level >= best.level ? item : best);
    return [{ date, index, level: trigger.level, episode: trigger.episode, triggerDate: trigger.date,
      coalesced: known.length > 1 || trigger.combined }];
  });
}

function scoreEntry(rows, review, protocol) {
  const markIndex = review.index + protocol.waitSessions;
  if (!rows[markIndex]) return { ...review, status: "awaiting_mark" };
  const days = rows.slice(review.index, markIndex + 1).map((row, i) => ({ ...row, i, deposit: i === 0 }));
  const values = LAGS.map((lag) => fillTrace(days, protocol.budgetCents, protocol, [lag]));
  const markDate = rows[markIndex].date;
  if (values.some(({ invested }) => invested !== protocol.budgetCents)) return { ...review, status: "unmatched_principal", markDate };
  const earliest = values[0].markedFundCents;
  const edge = values.map(({ markedFundCents }) => (markedFundCents / earliest - 1) * 100);
  const drop = days[0].bucket === "drop";
  return { ...review, status: "priced", markDate, drop,
    edges: { fixedOne: edge[1], fixedThree: edge[2], fixedFive: edge[3], oneAfterDrop: drop ? edge[1] : 0,
      hindsightBest: Math.max(...edge) } };
}

function summarize(reviews) {
  const priced = reviews.filter(({ status }) => status === "priced");
  const byEpisode = new Map();
  for (const row of priced) {
    if (!byEpisode.has(row.episode)) byEpisode.set(row.episode, []);
    byEpisode.get(row.episode).push(row);
  }
  const policies = ["fixedOne", "fixedThree", "fixedFive", "oneAfterDrop", "hindsightBest"];
  const stats = (key) => {
    const values = priced.map(({ edges }) => edges[key]);
    const episodes = [...byEpisode].map(([episode, rows]) => ({ episode, edge: mean(rows.map(({ edges }) => edges[key])) }));
    const best = episodes.reduce((highest, row) => !highest || row.edge > highest.edge ? row : highest, null);
    const worstWithoutOneEpisode = episodes.length > 1 ? mean(episodes.filter((row) => row !== best).map(({ edge }) => edge)) : null;
    return { meanByReviewPercent: mean(values), meanByEpisodePercent: mean(episodes.map(({ edge }) => edge)),
      worstWithoutOneEpisodePercent: worstWithoutOneEpisode, omittedEpisodeStart: episodes.length > 1 ? best.episode : null,
      winningReviews: values.filter((value) => value > EPS).length, losingReviews: values.filter((value) => value < -EPS).length };
  };
  const levels = Object.fromEntries([15, 20].map((level) => {
    const cases = priced.filter((row) => row.level === level);
    return [level, { reviews: cases.length, episodes: new Set(cases.map(({ episode }) => episode)).size,
      meansPercent: Object.fromEntries(policies.map((key) => [key, mean(cases.map(({ edges }) => edges[key]))])) }];
  }));
  return { reviews: reviews.length, priced: priced.length, episodes: byEpisode.size,
    awaitingMark: reviews.filter(({ status }) => status === "awaiting_mark").length,
    unmatchedPrincipal: reviews.filter(({ status }) => status === "unmatched_principal").length,
    dropReviews: priced.filter(({ drop }) => drop).length, levels, policies: Object.fromEntries(policies.map((key) => [key, stats(key)])) };
}

function replayReviewEntries({ rows, market, protocol, from, includeCutoff = false, vxn = null, includePlacebo = false, includeRisk = false,
  includeNormalized = false, includeJoint = false, includeRoundLags = false, includeRoundAccess = false,
  includeNqBound = false, includeContinuation = false }) {
  if (protocol?.waitSessions !== 22 || protocol.reservePercent !== 50 || !Number.isSafeInteger(protocol.budgetCents) ||
      protocol.budgetCents < 1 || (from && !isDate(from)) || !rows.length || !market.length ||
      market.some(({ date, adjustedClose }, i) =>
        !isDate(date) || (i && date <= market[i - 1].date) || !Number.isFinite(adjustedClose) || adjustedClose <= 0) ||
      rows.some(({ date, nav, headroom, minOrderCents, bucket }, i) =>
        !isDate(date) || (i && date <= rows[i - 1].date) || !Number.isFinite(nav) || nav <= 0 ||
        !(headroom === Infinity || Number.isSafeInteger(headroom) && headroom >= 0) ||
        !Number.isSafeInteger(minOrderCents) || minOrderCents <= 0 || !["drop", "rise", "neither"].includes(bucket))) {
    throw new Error("Use a chronological dealing calendar with capacity, known prior closes and the day-22 half-lot protocol");
  }
  const mode = (peakMode) => {
    const events = alignReviewEntries(rows, market, peakMode).filter(({ date }) => !from || date >= from)
      .map((review) => scoreEntry(rows, review, protocol));
    const rankRows = vxn ? events.filter(({ date, status }) => status === "priced" && date >= VXN_COVERAGE_FROM && market[506]?.date <= date)
      .map(({ index }) => rows[index]) : [];
    const ranks = rankRows.length ? vxnRankMap(rankRows, market, vxn, rankRows[0].date, rows.at(-1).date) : new Map();
    return { ...summarize(events), since2015: summarize(events.filter(({ date }) => date >= "2015-01-01")),
      ...(includeCutoff ? { cutoff: buildReviewCutoffSensitivity(rows, events, protocol) } : {}),
      ...(vxn ? { vxn: { coverageFrom: VXN_COVERAGE_FROM, ...auditReviewVxn(events, ranks) } } : {}),
      ...(includePlacebo ? { placebo: buildReviewPlacebo(rows, market, events, protocol, peakMode) } : {}),
      ...(includeRisk ? { risk: auditReviewRisk(rows, events, protocol) } : {}),
      ...(includeNormalized ? { normalizedDrop: auditNormalizedReview(rows, market, events) } : {}),
      ...(includeJoint || includeRoundLags || includeRoundAccess ?
        { joint: auditJointReview(rows, events, protocol, includeRoundLags, includeRoundAccess) } : {}),
      ...(includeNqBound ? { nqBound: auditReviewNqBounds(events) } : {}),
      ...(includeContinuation ? { continuation: auditReviewContinuation(rows, market, events, protocol) } : {}),
      events: events.map(({ index, ...row }) => row) };
  };
  return { scope: "historical_first_review_with_extra_principal_already_funded", history: mode("history"), rolling252: mode("rolling252") };
}

module.exports = { replayReviewEntries, alignReviewEntries, alignReviewSignals };
