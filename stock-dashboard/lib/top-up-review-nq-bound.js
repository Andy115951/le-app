const EPS = 1e-8;
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

function episodeBounds(rows) {
  const byEpisode = new Map();
  for (const row of rows) {
    const group = byEpisode.get(row.episode) ?? [];
    group.push(row);
    byEpisode.set(row.episode, group);
  }
  const groups = [...byEpisode.values()];
  const equalEpisode = (pick) => mean(groups.map((group) => mean(group.map(pick))));
  const base = equalEpisode(({ fixed2 }) => fixed2);
  const range = (key) => groups.length ? ["lower", "upper"].map((bound) =>
    equalEpisode((row) => row[key][bound] - row.fixed2)) : null;
  return { reviews: rows.length, episodes: byEpisode.size, fixed2Waits: rows.filter(({ drop }) => drop).length,
    fixed2EdgeVsEarliestPercent: base, vetoOnlyIncrementVsFixed2Points: range("veto"),
    anyOneDaySwitchIncrementVsFixed2Points: range("switch"),
    vetoCanImproveReviews: rows.filter(({ veto, fixed2 }) => veto.upper > fixed2 + EPS).length,
    switchCanImproveReviews: rows.filter((row) => row.switch.upper > row.fixed2 + EPS).length };
}

function auditReviewNqBounds(reviews) {
  const rows = reviews.filter(({ status }) => status === "priced").map(({ date, episode, drop, edges }) => {
    const fixed2 = edges.oneAfterDrop;
    const one = edges.fixedOne;
    if (!Number.isFinite(one) || !Number.isFinite(fixed2) || Math.abs(fixed2 - (drop ? one : 0)) > EPS) {
      throw new Error("The NQ bounds must use the original paired earliest and one-day outcomes");
    }
    const limits = (waitPayoff) => ({ lower: Math.min(waitPayoff, 0), upper: Math.max(waitPayoff, 0) });
    return { date, episode, drop, fixed2, veto: limits(fixed2), switch: limits(one) };
  });
  const recent = rows.filter(({ date }) => date >= "2015-01-01");
  return { scope: "nav_only_binary_decision_bounds_no_observed_intraday_quotes_no_prediction",
    comparison: "existing_confirmed_ndx_2_percent_first_review_wait",
    all: episodeBounds(rows), since2015: episodeBounds(recent),
    since2015Without2020: episodeBounds(recent.filter(({ episode }) => !episode.startsWith("2020-"))),
    unresolvedReviews: reviews.filter(({ status }) => status !== "priced").length, reviews: rows };
}

module.exports = { auditReviewNqBounds };
