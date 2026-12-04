const { fillTrace } = require("./top-up-burst-study");

const OFFSETS = [0, 1, 2], EPS = 1e-8;
const KEYS = ["cutoffOnly", "fixedOneIncrement", "lockedSignalIncrement", "refreshedSignalIncrement",
  "lockedSignalTotal", "refreshedSignalTotal"];
const mean = (xs) => xs.length ? xs.reduce((sum, value) => sum + value, 0) / xs.length : null;

function scoreCutoffReview(rows, review, protocol) {
  if (review.status !== "priced") return null;
  const markIndex = review.index + protocol.waitSessions;
  if (!rows[markIndex] || rows[markIndex].date !== review.markDate) throw new Error("Cutoff variants must use the original common mark");
  const plan = (offset) => rows.slice(review.index + offset, markIndex + 1).map((row, i) => ({ ...row, i, deposit: i === 0 }));
  const scored = OFFSETS.map((offset) => {
    const days = plan(offset);
    const [earliest, waited] = [0, 1].map((lag) => fillTrace(days, protocol.budgetCents, protocol, [lag]));
    return { offset, earliest, waited, entryDate: days[0].date, refreshedDrop: days[0].bucket === "drop" };
  });
  if (scored.some(({ earliest, waited }) => [earliest, waited].some(({ invested }) => invested !== protocol.budgetCents))) return null;
  const timely = scored[0].earliest.markedFundCents;
  const diff = (first, second) => (first - second) / timely * 100;
  const lockedDrop = scored[0].refreshedDrop;
  if (lockedDrop !== review.drop) throw new Error("The locked signal must reproduce the original timely review");
  return { date: review.date, episode: review.episode, level: review.level, markDate: review.markDate, lockedDrop,
    scenarios: scored.map(({ offset, earliest, waited, entryDate, refreshedDrop }) => {
      const late = earliest.markedFundCents, wait = waited.markedFundCents;
      const locked = lockedDrop ? wait : late, refreshed = refreshedDrop ? wait : late;
      const edges = { cutoffOnly: diff(late, timely), fixedOneIncrement: diff(wait, late),
        lockedSignalIncrement: diff(locked, late), refreshedSignalIncrement: diff(refreshed, late),
        lockedSignalTotal: diff(locked, timely), refreshedSignalTotal: diff(refreshed, timely) };
      if (Math.abs(edges.cutoffOnly + edges.lockedSignalIncrement - edges.lockedSignalTotal) > EPS ||
          Math.abs(edges.cutoffOnly + edges.refreshedSignalIncrement - edges.refreshedSignalTotal) > EPS ||
          (!offset && Math.abs(edges.lockedSignalTotal - review.edges.oneAfterDrop) > EPS)) {
        throw new Error("Cutoff and signal effects must reconcile to the timely baseline");
      }
      return { offset, entryDate, refreshedDrop, edges };
    }) };
}

function summarizeCutoff(lots) {
  const byEpisode = new Map();
  for (const lot of lots) {
    if (!byEpisode.has(lot.episode)) byEpisode.set(lot.episode, []);
    byEpisode.get(lot.episode).push(lot);
  }
  const episodeLots = [...byEpisode.values()];
  return { reviews: lots.length, episodes: byEpisode.size, offsets: OFFSETS.map((offset) => {
    const scenarios = lots.map((lot) => lot.scenarios[offset]);
    return { offset, changedSignalReviews: lots.filter(({ lockedDrop, scenarios }) => scenarios[offset].refreshedDrop !== lockedDrop).length,
      refreshedDropReviews: scenarios.filter(({ refreshedDrop }) => refreshedDrop).length,
      byReviewPoints: Object.fromEntries(KEYS.map((key) => [key, mean(scenarios.map(({ edges }) => edges[key]))])),
      byEpisodePoints: Object.fromEntries(KEYS.map((key) => [key, mean(episodeLots.map((rows) =>
        mean(rows.map(({ scenarios }) => scenarios[offset].edges[key]))))])) };
  }) };
}

function buildReviewCutoffSensitivity(rows, reviews, protocol) {
  const lots = reviews.flatMap((review) => {
    const row = scoreCutoffReview(rows, review, protocol);
    return row ? [row] : [];
  });
  const recent = lots.filter(({ date }) => date >= "2015-01-01");
  return { scope: "paired_first_review_cutoff_scenarios_same_principal_same_mark", pricedBeforeCutoffFilter: reviews.filter(({ status }) =>
    status === "priced").length, all: summarizeCutoff(lots), since2015: summarizeCutoff(recent),
    since2015Without2020: summarizeCutoff(recent.filter(({ episode }) => !episode.startsWith("2020-"))), lots };
}

module.exports = { buildReviewCutoffSensitivity };
