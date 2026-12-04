import southern from "./qdii-southern-shadow.js";
import bursts from "./top-up-burst-study.js";
import regime from "./top-up-five-day-regime.js";
import { measurementRules, vxnObservationReview } from "./vxn-southern-measurement.mjs";

// Majority vote of the five historical 2015-2019 Cathay training tables; no fit on future data.
const WAITS = [[true, true], [true, false], [false, true], [true, true], [true, false]];
const DEADLINE = 22;
const ARMS = ["earliest", "directionOnly", "vxnVeto"];

function lagFrom(days, start, withVxn) {
  for (const [lag, rules] of WAITS.entries()) {
    const day = days[start + lag];
    if (!day) return { waitingFor: "next_dealing_day" };
    if (!rules[day.direction === "down" ? 0 : 1]) return { lag };
    if (withVxn) {
      if (day.rank?.status !== "ranked_from_cutoff_snapshot") return { waitingFor: "missing_cutoff_rank", date: day.date };
      if (day.rank.high) return { lag };
    }
  }
  return { lag: WAITS.length };
}

export function evaluateVxnShadowHorizon(days, protocol, months) {
  const arrivals = days.filter(({ deposit }) => deposit).slice(0, months);
  const unfunded = { months, fundedMonths: arrivals.length, edgeVsEarliestPercent: null, edgeVsDirectionPoints: null };
  if (!arrivals.length) return { ...unfunded, status: "awaiting_verified_dealing_days" };
  const mark = arrivals.at(-1).i + DEADLINE;
  if (arrivals.length !== months || !days[mark]) return { ...unfunded, status: "awaiting_common_mark" };
  const plan = days.slice(0, mark + 1).map((d) => ({ ...d, deposit: d.deposit && d.i <= arrivals.at(-1).i }));
  const lags = Object.fromEntries(ARMS.map((key) => [key, arrivals.map(({ i }) =>
    key === "earliest" ? { lag: 0 } : lagFrom(plan, i, key === "vxnVeto"))]));
  const gap = lags.vxnVeto.find(({ waitingFor }) => waitingFor);
  if (gap) return { ...unfunded, status: "missing_cutoff_rank", firstMissing: gap.date, markDate: days[mark].date };
  const principalCents = arrivals.length * protocol.budgetCents;
  const simulate = (l) => {
    const trace = bursts.fillTrace(plan, protocol.budgetCents, protocol, l);
    return { principalCents, investedCents: trace.invested, valueCents: trace.markedFundCents + principalCents - trace.invested,
      waits: l.filter(Boolean).length };
  };
  const outcomes = Object.fromEntries(ARMS.map((key) => [key, simulate(lags[key].map(({ lag }) => lag))]));
  if (Object.values(outcomes).some(({ investedCents }) => investedCents !== principalCents)) {
    return { ...unfunded, status: "unmatched_principal", markDate: days[mark].date };
  }
  const edge = (outcome) => (outcome.valueCents / outcomes.earliest.valueCents - 1) * 100;
  const changed = lags.vxnVeto.flatMap(({ lag }, i) => lag !== lags.directionOnly[i].lag ? [i] : []);
  const changedFundingQuarters = new Set(changed.map((i) => {
    const { date } = arrivals[i];
    return `${date.slice(0, 4)}-Q${Math.ceil(Number(date.slice(5, 7)) / 3)}`;
  })).size;
  const omitOneChange = months === measurementRules.primaryMonths ? changed.map((omitted) => {
    const omittedReplay = simulate(lags.vxnVeto.map(({ lag }, i) => i === omitted ? lags.directionOnly[i].lag : lag));
    const matched = omittedReplay.investedCents === principalCents;
    return { date: arrivals[omitted].date, edgeVsEarliestPercent: matched ? edge(omittedReplay) : null,
      edgeVsDirectionPoints: matched ? edge(omittedReplay) - edge(outcomes.directionOnly) : null };
  }) : undefined;
  return { ...unfunded, status: "paired_observation", markDate: days[mark].date,
    changedFundingDecisions: changed.length, changedFundingQuarters, ...(omitOneChange ? { omitOneChange } : {}),
    edgeVsEarliestPercent: edge(outcomes.vxnVeto), edgeVsDirectionPoints: edge(outcomes.vxnVeto) - edge(outcomes.directionOnly), outcomes };
}

export function buildVxnSouthernShadow({ protocol, archive, market, checkedMarket, rank, asOf }) {
  if (archive.firstUnarchived || archive.archivedReceipts !== archive.receipts?.length) {
    throw new Error("VXN comparison needs the strict Southern receipt prefix");
  }
  const base = southern.buildSouthernShadow({ protocol, receipts: archive.receipts, asOf, market,
    marketCalendarThrough: checkedMarket.calendarVerifiedThrough, missingMarketCloses: checkedMarket.waitingForConfirmedCloses });
  const direction = regime.trailingDirection(market);
  const marks = new Map(archive.receipts.filter(({ entry }) => entry.kind === "nav").map(({ entry }) => [entry.date, entry.reinvestedNav]));
  const ranks = new Map(rank.details.map((row) => [row.date, row]));
  if (ranks.size !== rank.details.length) throw new Error("Each dealing day needs one selected point-in-time rank");
  const rows = archive.receipts.filter(({ entry }) => entry.kind === "open" && base.through && entry.date <= base.through)
    .map(({ entry }) => entry).sort((a, b) => a.date.localeCompare(b.date));
  let lastMonth = "", pending = 0, paid = 0;
  const days = rows.map((row, i) => {
    const { date, limitCents, minOrderCents, priorCloseDate } = row;
    const month = date.slice(0, 7), deposit = lastMonth !== month;
    if (deposit) pending += protocol.ordinaryCents;
    lastMonth = month;
    const ordinary = Math.min(pending, limitCents);
    if (ordinary >= minOrderCents) { pending -= ordinary; paid += ordinary; }
    const current = ranks.get(date);
    if (current && current.expectedDate !== priorCloseDate) throw new Error("VXN rank and the Southern receipt disagree on the prior market close");
    return { date, i, deposit, minOrderCents, headroom: limitCents - (ordinary >= minOrderCents ? ordinary : 0), nav: marks.get(date),
      direction: direction(row), rank: current };
  });
  if (days.length !== base.validationDealingDays || paid !== base.ordinaryDcaModel.investedCents || pending !== base.ordinaryDcaModel.queuedCents) {
    throw new Error("VXN comparison must use the verified Southern valuation days and DCA queue");
  }
  const decisions = days.filter(({ deposit }) => deposit).map(({ i }) => lagFrom(days, i, true));
  const horizons = protocol.horizons.map((months) => evaluateVxnShadowHorizon(days, protocol, months));
  return { scope: "vxn_candidate_observational_shadow_no_orders_or_adoption", model: "cathay_2015_2019_direction_majority_vxn_veto_v1",
    start: protocol.start, through: base.through, validationDealingDays: days.length, firstMissing: base.firstMissing,
    rankedDealingDays: days.filter(({ rank: r }) => r?.status === "ranked_from_cutoff_snapshot").length,
    resolvedFundingDecisions: decisions.filter(({ lag }) => lag !== undefined).length,
    firstMissingCutoffRank: decisions.find(({ waitingFor }) => waitingFor === "missing_cutoff_rank")?.date ?? null,
    status: base.status, horizons, review: vxnObservationReview(horizons.find(({ months }) => months === measurementRules.primaryMonths)),
    authorizesChange: false };
}
