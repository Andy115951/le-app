const { scanDrawdown } = require("./top-up-trend-study");
const { replaySouthernSharedQueue } = require("./qdii-southern-shared-queue");

const POLICIES = ["earliest", "fixed22", "review15And20", "review15And20SameDay"];

function reviewDates(rows, market) {
  const snapshots = scanDrawdown(market, "history");
  const reviews = [];
  let cursor = 0;
  for (const [i, day] of rows.entries()) {
    const signals = [];
    while (snapshots[cursor]?.date < day.date) {
      const { date, episode, hits } = snapshots[cursor++];
      const levels = hits.filter((level) => level >= 15);
      if (i > 0 && levels.length) signals.push({ closeDate: date, episode, levels });
    }
    if (signals.length) reviews.push({ date: day.date, index: day.index,
      level: Math.max(...signals.flatMap(({ levels }) => levels)), signals });
  }
  return reviews;
}

function replaySouthernReviewQueue({ rows, budgetCents, protocol, reviews, deposits }) {
  const addOn = (sameDay) => deposits.map(({ index, date }) => {
    const hit = reviews.find((review) => (sameDay ? review.index >= index : review.index > index) &&
      review.index - index < protocol.waitSessions);
    return { date, lag: hit ? hit.index - index : protocol.waitSessions, releaseDate: hit?.date ?? null };
  });
  const schedules = { review15And20: addOn(false), review15And20SameDay: addOn(true) };
  const resolveLag = (policy, i) => schedules[policy]?.[i].lag;
  const result = replaySouthernSharedQueue({ rows, deposits, budgetCents, protocol, policies: POLICIES, resolveLag,
    comparePairs: [["review15And20", "fixed22"], ["review15And20SameDay", "review15And20"]] });
  return { ...result, earlyReleaseByPolicy: Object.fromEntries(Object.entries(schedules).map(([policy, lots]) =>
    [policy, lots.filter(({ releaseDate }) => releaseDate)])) };
}

module.exports = { reviewDates, replaySouthernReviewQueue };
