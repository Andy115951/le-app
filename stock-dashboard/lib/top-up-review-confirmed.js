const { fillTrace } = require("./top-up-burst-study");

const EPS = 1e-8;
const mean = (xs) => xs.length ? xs.reduce((sum, value) => sum + value, 0) / xs.length : null;

function evaluate(rows, review, protocol, indices) {
  if (review.status !== "priced") return null;
  const mark = review.index + protocol.waitSessions;
  const days = rows.slice(review.index, mark + 1).map((row, i) => ({ ...row, i, deposit: i === 0 }));
  if (days.at(-1)?.date !== review.markDate || days.length !== protocol.waitSessions + 1) {
    throw new Error("Continuation must keep the established first-review mark");
  }
  const observed = days.slice(0, 2).map(({ date, priorCloseDate }) => {
    const index = indices.get(priorCloseDate);
    if (index === undefined || priorCloseDate >= date) throw new Error("Continuation needs the verified close strictly before each decision");
    return index;
  });
  const consecutive = observed[1] === observed[0] + 1;
  const extend = review.drop && consecutive && days[1].bucket === "drop";
  const values = [0, 1, 2].map((lag) => fillTrace(days, protocol.budgetCents, protocol, [lag]));
  if (values.some(({ invested }) => invested !== protocol.budgetCents)) return null;
  const edge = (lag) => (values[lag].markedFundCents / values[0].markedFundCents - 1) * 100;
  const first = review.drop ? edge(1) : 0;
  const fixedTwo = review.drop ? edge(2) : 0;
  const conditional = extend ? fixedTwo : first;
  if (Math.abs(first - review.edges.oneAfterDrop) > EPS) throw new Error("Continuation changed the original wait-one result");
  return { date: review.date, markDate: review.markDate, episode: review.episode, drop: review.drop,
    priorCloseDate: days[0].priorCloseDate, checkpointDate: days[1].date, checkpointCloseDate: days[1].priorCloseDate,
    consecutive, extend, anyExecutionChange: extend && values[2].amounts.some((value, i) => value !== values[1].amounts[i]),
    oneAfterDropPercent: first, twoAfterDropPercent: fixedTwo, confirmedContinuationPercent: conditional };
}

function summarize(rows) {
  const byEpisode = new Map();
  for (const row of rows) {
    const same = byEpisode.get(row.episode) ?? [];
    same.push(row);
    byEpisode.set(row.episode, same);
  }
  const groups = [...byEpisode.values()];
  const score = (pick) => mean(groups.map((group) => mean(group.map(pick))));
  const delta = (row) => row.twoAfterDropPercent - row.oneAfterDropPercent;
  const blind = mean(groups.map((group) => {
    const eligible = group.filter(({ drop, consecutive }) => drop && consecutive);
    if (!eligible.length) return 0;
    return eligible.filter(({ extend }) => extend).length * mean(eligible.map(delta)) / group.length;
  }));
  const realized = score((row) => row.extend ? delta(row) : 0);
  const active = rows.filter(({ drop }) => drop);
  return { reviews: rows.length, episodes: byEpisode.size, initialWaits: active.length,
    repeatedOrSkippedUsClose: active.filter(({ consecutive }) => !consecutive).length,
    extraWaits: rows.filter(({ extend }) => extend).length,
    extraWaitsChangingFills: rows.filter(({ anyExecutionChange }) => anyExecutionChange).length,
    meanOneDayPercent: score((row) => row.oneAfterDropPercent), meanFixedTwoDayPercent: score((row) => row.twoAfterDropPercent),
    meanConditionalPercent: score((row) => row.confirmedContinuationPercent),
    conditionalMinusOneDayPoints: realized,
    meanBlindSameExtensionCountIncrementPoints: blind,
    conditionalMinusBlindPoints: realized === null ? null : realized - blind,
    perfectEligibleExtensionUpperPoints: score((row) => row.drop && row.consecutive ? Math.max(0, delta(row)) : 0) };
}

function auditReviewContinuation(rows, market, reviews, protocol) {
  const indices = new Map(market.map(({ date }, i) => [date, i]));
  const priced = reviews.filter(({ status }) => status === "priced");
  const lots = priced.flatMap((review) => {
    const result = evaluate(rows, review, protocol, indices);
    return result ? [result] : [];
  });
  const recent = lots.filter(({ date }) => date >= "2015-01-01");
  return { scope: "historical_first_review_two_consecutive_confirmed_drops_same_principal",
    excludedForUnequalDeployment: priced.length - lots.length, all: summarize(lots), since2015: summarize(recent),
    since2015Without2020: summarize(recent.filter(({ episode }) => !episode.startsWith("2020-"))),
    triggeredOnly: summarize(lots.filter(({ drop }) => drop)), lots };
}

module.exports = { auditReviewContinuation };
