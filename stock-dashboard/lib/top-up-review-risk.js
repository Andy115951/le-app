const { fillTrace } = require("./top-up-burst-study");

const FRACTIONS = [0, 25, 50, 75], EPS = 1e-8;
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

function computePath(days, trace, protocol) {
  const principal = protocol.budgetCents;
  const fee = 1 + protocol.purchaseFeeBps / 10000;
  let cash = principal, units = 0, worst5 = 0, worst22 = 0, centDays = 0, terminal = principal;
  days.forEach(({ nav }, i) => {
    const amount = trace.amounts[i];
    cash -= amount;
    units += amount / fee / nav;
    terminal = cash + units * nav;
    const change = (terminal / principal - 1) * 100;
    if (i <= 5) worst5 = Math.min(worst5, change);
    worst22 = Math.min(worst22, change);
    if (i < days.length - 1) centDays += cash;
  });
  if (principal - cash !== trace.invested || Math.abs(terminal - trace.markedFundCents - cash) > EPS * principal) {
    throw new Error("Marked risk path must reconcile to fill trace and principal");
  }
  return { worst5, worst22, terminal, cashDays: centDays / principal };
}

function scoreReviewRisk(rows, review, protocol) {
  if (review.status !== "priced") return null;
  const { index, markDate, date, episode, drop } = review;
  const days = rows.slice(index, index + protocol.waitSessions + 1).map((row, i) => ({ ...row, i, deposit: i === 0 }));
  if (days.at(-1)?.date !== markDate) throw new Error("Risk comparison cannot change the review mark");
  const traces = FRACTIONS.map((reservePercent) => fillTrace(days, protocol.budgetCents, { ...protocol, reservePercent }, [drop ? 1 : 0]));
  if (traces.some(({ invested }) => invested !== protocol.budgetCents)) return null;
  const [base, ...paths] = traces.map((trace) => computePath(days, trace, protocol));
  const fractions = Object.fromEntries(paths.map((path, j) => {
    const terminalEdgePercent = (path.terminal / base.terminal - 1) * 100;
    return [FRACTIONS[j + 1], { terminalEdgePercent, worst5ImprovementPoints: path.worst5 - base.worst5,
      worst22ImprovementPoints: path.worst22 - base.worst22, extraCashDealingDays: path.cashDays - base.cashDays,
      changedFills: traces[j + 1].amounts.some((amount, i) => amount !== traces[0].amounts[i]) }];
  }));
  if (Math.abs(fractions[50].terminalEdgePercent - review.edges.oneAfterDrop) > EPS) {
    throw new Error("Risk replay must reproduce the original half-lot edge");
  }
  return { date, episode, drop, markDate, earliestWorst5Percent: base.worst5, earliestWorst22Percent: base.worst22, fractions };
}

function summarize(rows) {
  const byEpisode = new Map();
  for (const row of rows) {
    const group = byEpisode.get(row.episode) ?? [];
    group.push(row);
    byEpisode.set(row.episode, group);
  }
  const equalEpisode = (pick) => mean([...byEpisode.values()].map((group) => mean(group.map(pick))));
  return { reviews: rows.length, episodes: byEpisode.size, earliestWorst5Percent: equalEpisode((r) => r.earliestWorst5Percent),
    earliestWorst22Percent: equalEpisode((r) => r.earliestWorst22Percent),
    fractions: Object.fromEntries(FRACTIONS.slice(1).map((pct) => {
      const cases = rows.map((row) => row.fractions[pct]);
      const metrics = ["terminalEdgePercent", "worst5ImprovementPoints", "worst22ImprovementPoints", "extraCashDealingDays"];
      return [pct, { ...Object.fromEntries(metrics.map((key) => [key, equalEpisode((row) => row.fractions[pct][key])])),
        changedFills: cases.filter((row) => row.changedFills).length,
        reviewsImprovedBoth22: cases.filter((row) => row.terminalEdgePercent > EPS && row.worst22ImprovementPoints > EPS).length,
        reviewsWorsenedBoth22: cases.filter((row) => row.terminalEdgePercent < -EPS && row.worst22ImprovementPoints < -EPS).length,
        reviewsReducedWorst5: cases.filter((row) => row.worst5ImprovementPoints > EPS).length,
        reviewsWorsenedWorst5: cases.filter((row) => row.worst5ImprovementPoints < -EPS).length }];
    })) };
}

function auditReviewRisk(rows, reviews, protocol) {
  const priced = reviews.filter(({ status }) => status === "priced");
  const lots = priced.flatMap((review) => {
    const result = scoreReviewRisk(rows, review, protocol);
    return result ? [result] : [];
  });
  const triggered = lots.filter(({ drop }) => drop);
  return { scope: "same_funded_single_review_realized_close_path_not_full_portfolio_risk", reserveFractions: FRACTIONS,
    pricedBeforeFractionFilter: priced.length, excludedForUnequalDeployment: priced.length - lots.length,
    allReviews: summarize(lots), triggeredOnly: summarize(triggered),
    since2015Triggered: summarize(triggered.filter(({ date }) => date >= "2015-01-01")),
    since2015TriggeredWithout2020: summarize(triggered.filter(({ date, episode }) => date >= "2015-01-01" && !episode.startsWith("2020-"))),
    lots };
}

module.exports = { auditReviewRisk };
