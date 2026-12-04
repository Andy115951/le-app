const { buildQdiiTopUpStudy } = require("./qdii-top-up-study");

const POLICIES = ["fixedDelay", "fixedSplit", "trendDelay", "trendSplit"];
const FOLLOW_UP_DAYS = [1095, 1825];
const DAY_MS = 86_400_000;
const EPSILON = 1e-9;
const ratio = (a, b) => (a / b - 1) * 100;
const avg = (xs) => xs.length ? xs.reduce((sum, value) => sum + value, 0) / xs.length : null;
const rounded = (x) => x === null ? null : Number(x.toFixed(6)) + 0;

function position(score, principal, markNav) {
  const cash = score.uninvestedCents;
  const investedValue = principal * (1 + score.returnPercent / 100) - cash;
  return { cash, units: Math.max(0, investedValue) / markNav };
}

function contrastPositions(candidate, baseline, markNav) {
  const candidateHoldings = candidate.units * markNav;
  const referenceHoldings = baseline.units * markNav;
  const holdingDelta = candidateHoldings - referenceHoldings;
  const cashDelta = candidate.cash - baseline.cash;
  const bothFullyInvested = candidate.cash === 0 && baseline.cash === 0;
  const crosses = Math.abs(holdingDelta) > EPSILON && Math.sign(holdingDelta) * Math.sign(cashDelta) < 0;
  return {
    bothFullyInvested,
    endValueEdgePercent: ratio(candidateHoldings + candidate.cash, referenceHoldings + baseline.cash),
    unitEdgePercent: bothFullyInvested ? ratio(candidate.units, baseline.units) : null,
    candidateMinusReferenceCashCents: cashDelta,
    breakevenNavMultipleIfNoMoreOrders: crosses ? -cashDelta / holdingDelta : null,
    candidateLeadsAboveBreakeven: crosses ? holdingDelta > 0 : null
  };
}

function summarize(reviews) {
  const settled = reviews.filter(({ contrast }) => contrast.bothFullyInvested);
  const grouped = new Map();
  for (const review of settled) {
    if (!grouped.has(review.episode)) grouped.set(review.episode, []);
    grouped.get(review.episode).push(review.contrast.unitEdgePercent);
  }
  return {
    pricedReviews: reviews.length,
    fullyInvestedReviews: settled.length,
    fullyInvestedEpisodes: grouped.size,
    equalEpisodeMeanUnitEdgePercent: rounded(avg([...grouped.values()].map(avg))),
    moreUnitsReviews: settled.filter(({ contrast }) => contrast.unitEdgePercent > EPSILON).length,
    fewerUnitsReviews: settled.filter(({ contrast }) => contrast.unitEdgePercent < -EPSILON).length,
    reviewsWithResidualCash: reviews.length - settled.length,
    residualRankingCanCross: reviews.filter(({ contrast }) => contrast.breakevenNavMultipleIfNoMoreOrders !== null).length,
    followupsAtObservedNav: Object.fromEntries(FOLLOW_UP_DAYS.map((days) =>
      [days, settled.filter(({ observedFollowups }) => observedFollowups.some((row) => row.days === days)).length]))
  };
}

function buildQdiiHoldingEdge(input) {
  const replay = buildQdiiTopUpStudy(input);
  const { trancheCents, through } = replay.rule;
  const navs = input.nav.filter(({ date }) => date <= through);
  const byDate = new Map(navs.map(({ date, nav }) => [date, nav]));
  const checkpoints = replay.horizons.map(({ calendarDays, reviews }) => {
    const priced = reviews.filter(({ status }) => status === "scored");
    const byPolicy = Object.fromEntries(POLICIES.map((policy) => {
      const scored = priced.map((review) => {
        const markNav = byDate.get(review.markDate);
        const candidate = position(review.policies[policy], trancheCents, markNav);
        const reference = position(review.policies.immediate, trancheCents, markNav);
        const contrast = contrastPositions(candidate, reference, markNav);
        const observedFollowups = contrast.bothFullyInvested && calendarDays === 365 ? FOLLOW_UP_DAYS.flatMap((days) => {
          const target = new Date(Date.parse(review.date) + days * DAY_MS).toISOString().slice(0, 10);
          const mark = navs.find(({ date }) => date >= target);
          if (!mark || mark.date <= review.markDate) return [];
          const endValueEdgePercent = contrastPositions(candidate, reference, mark.nav).endValueEdgePercent;
          return [{ days, date: mark.date, endValueEdgePercent: rounded(endValueEdgePercent) }];
        }) : [];
        return { date: review.date, episode: review.episode, markDate: review.markDate, contrast, observedFollowups };
      });
      return [policy, { ...summarize(scored), reviews: scored }];
    }));
    return { calendarDays, skippedUnknownQuota: reviews.filter(({ status }) => status === "unknown_quota").length,
      notMature: reviews.filter(({ status }) => status === "not_mature").length, policies: byPolicy };
  });
  return { version: "qdii-holding-edge-v1", scope: "retrospective_earmarked_extra_only", rule: replay.rule, checkpoints };
}

module.exports = { buildQdiiHoldingEdge, contrastPositions };
