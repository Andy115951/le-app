const EPS = 1e-8;
const PAYDAYS = [1, 14, 28];
const PAIRED_POLICIES = ["price", "withRelative"];
const MISSING_PAIR = "missing_conservative_cutoff_pair";
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const isDate = (date) => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;

function comparedLot(row) {
  const base = { payday: row.payday, fundingDate: row.fundingDate ?? null, status: row.status };
  if (row.status !== "matched_observation") {
    const pairGaps = PAIRED_POLICIES.flatMap((policy) => {
      const decision = row.decisions?.[policy];
      if (decision?.status !== MISSING_PAIR) return [];
      const { date, checkpoint } = decision;
      if (!isDate(row.fundingDate) || !isDate(date) || !Number.isInteger(checkpoint) || checkpoint < 0 || checkpoint >= 5 ||
          (checkpoint === 0 ? date !== row.fundingDate : date <= row.fundingDate)) {
        throw new Error("A missing cutoff pair must have a dated frozen checkpoint");
      }
      return [{ policy, date, checkpoint, stage: checkpoint === 0 ? "entry" : "recheck" }];
    });
    const entry = pairGaps.filter(({ stage }) => stage === "entry");
    if ((row.status === MISSING_PAIR) !== (pairGaps.length > 0) || (entry.length === 1)) {
      throw new Error("The two frozen policies share the same entry pair");
    }
    return { ...base, ...(pairGaps.length ? { pairGaps } : {}) };
  }
  const { earliest, price, withRelative } = row.edges ?? {};
  const priceDecision = row.decisions?.price, volDecision = row.decisions?.withRelative;
  if (earliest !== 0 || !Number.isFinite(price) || !Number.isFinite(withRelative) || price <= -100 || withRelative <= -100 ||
      !isDate(row.fundingDate) || !isDate(row.mark) || [priceDecision, volDecision].some((decision) =>
        decision?.status !== "released" || !Number.isInteger(decision.lag) || decision.lag < 0 || decision.lag > 5 ||
        !isDate(decision.date) || decision.date < row.fundingDate || decision.date > row.mark ||
        (decision.date === row.fundingDate) !== (decision.lag === 0))) {
    throw new Error("A matched lot needs its common mark, paired edges and verified release instructions");
  }
  const releaseChanged = priceDecision.date !== volDecision.date;
  if ((priceDecision.lag === 0) !== (volDecision.lag === 0)) throw new Error("Frozen entry decisions cannot diverge");
  if (releaseChanged !== (priceDecision.lag !== volDecision.lag) || (!releaseChanged && Math.abs(withRelative - price) > EPS)) {
    throw new Error("Identical release instructions must replay the same result");
  }
  return { ...base, mark: row.mark, priceRelease: priceDecision.date, volatilityRelease: volDecision.date, releaseChanged,
    priceVsEarliestPercent: price, volatilityVsEarliestPercent: withRelative,
    volatilityVsPricePercent: 100 * (withRelative - price) / (100 + price) };
}

function summarizeAmount(budgetCents, rows) {
  const byFundingDate = new Map();
  for (const row of rows.filter(({ status }) => status === "matched_observation")) {
    const { payday, ...lot } = row;
    const prior = byFundingDate.get(lot.fundingDate);
    if (prior && (prior.priceRelease !== lot.priceRelease || prior.volatilityRelease !== lot.volatilityRelease ||
        Math.abs(prior.priceVsEarliestPercent - lot.priceVsEarliestPercent) > EPS ||
        Math.abs(prior.volatilityVsEarliestPercent - lot.volatilityVsEarliestPercent) > EPS)) {
      throw new Error("Identical funding dates at the same amount cannot have conflicting results");
    }
    if (!prior) byFundingDate.set(lot.fundingDate, lot);
  }
  const matched = [...byFundingDate.values()];
  const full = rows.length === PAYDAYS.length && rows.every(({ status }) => status === "matched_observation");
  // Drop an actual funding date, not just one of its nominal payday aliases.
  const stats = (field) => {
    if (!full) return { average: null, worstOmission: null };
    const values = matched.map((row) => row[field]);
    const deletions = values.length > 1 ? values.map((_, omit) => mean(values.filter((__, i) => i !== omit))) : [];
    return { average: mean(values), worstOmission: deletions.length ? Math.min(...deletions) : null };
  };
  const versusPrice = stats("volatilityVsPricePercent"), versusEarliest = stats("volatilityVsEarliestPercent");
  return { budgetCents, rows, allPaydaysMatched: full, distinctMatchedFundingDates: matched.length,
    distinctDatesWithDifferentRelease: matched.filter(({ releaseChanged }) => releaseChanged).length,
    distinctDatesBeatingPriceAndEarliest: matched.filter(({ volatilityVsPricePercent, volatilityVsEarliestPercent }) =>
      volatilityVsPricePercent > EPS && volatilityVsEarliestPercent > EPS).length,
    equalDateMeanVsPricePercent: versusPrice.average, worstLeaveOneFundingDateOutVsPricePercent: versusPrice.worstOmission,
    equalDateMeanVsEarliestPercent: versusEarliest.average, worstLeaveOneFundingDateOutVsEarliestPercent: versusEarliest.worstOmission };
}

function buildFiveDayIncremental(observation, protocol) {
  if (observation?.scope !== "read_only_2026_funding_observation_no_orders_or_strategy_promotion" ||
      observation?.scoringRegistration?.status !== "verified_pre_start_scoring" ||
      observation.start !== protocol.start || observation.fundingYear !== protocol.fundingYear ||
      !Array.isArray(observation.outcomes)) throw new Error("Use the frozen observer's verified replay output");
  const seen = new Set();
  const budgets = new Map(protocol.budgetCents.map((amount) => [amount, []]));
  for (const row of observation.outcomes) {
    const key = `${row.budgetCents}:${row.payday}`;
    if (!budgets.has(row.budgetCents) || !PAYDAYS.includes(row.payday) || seen.has(key)) {
      throw new Error("Unexpected or duplicate frozen funding schedule");
    }
    seen.add(key);
    budgets.get(row.budgetCents).push(comparedLot(row));
  }
  const all = [...budgets.values()].flat();
  const scored = all.filter(({ status }) => status === "matched_observation");
  const marks = new Set(scored.map(({ mark }) => mark));
  if ((all.length > 0 && all.length !== budgets.size * PAYDAYS.length) || marks.size > 1 ||
      scored.length !== observation.scoredSchedules || all.filter(({ fundingDate }) => fundingDate !== null).length !== observation.modeledFundedSchedules) {
    throw new Error("Frozen schedule counts and common valuation must reconcile");
  }
  const amounts = [...budgets].map(([amount, rows]) => summarizeAmount(amount, rows.sort((a, b) => a.payday - b.payday)));
  const uniqueDates = (xs) => [...new Set(xs)].sort();
  const pairGaps = all.flatMap((row) => row.pairGaps ?? []);
  const opening = observation.firstOpeningGap;
  const coverage = {
    openingEvidenceGap: opening ? { date: opening.date, reason: opening.reason } : null,
    entryPairGapDates: uniqueDates(pairGaps.filter(({ stage }) => stage === "entry").map(({ date }) => date)),
    recheckPairGapDates: uniqueDates(pairGaps.filter(({ stage }) => stage === "recheck").map(({ date }) => date)),
    waitingForOfficialNav: all.filter(({ status }) => status === "awaiting_source_verified_nav").length,
    waitingForCommonMark: all.filter(({ status }) => status === "awaiting_common_mark").length
  };
  return { scope: "frozen_observation_incremental_attribution_not_independent_evidence", asOf: observation.asOf,
    observationStatus: observation.status, scoredSchedules: scored.length, commonMark: scored[0]?.mark ?? null,
    distinctMatchedFundingDatesAcrossAmounts: new Set(scored.map(({ fundingDate }) => fundingDate)).size,
    verifiedScoringFiles: observation.scoringRegistration.files, coverage, amounts, authorizesChange: false };
}

module.exports = { buildFiveDayIncremental };
