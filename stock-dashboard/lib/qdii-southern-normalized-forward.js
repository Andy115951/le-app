const { digest } = require("./top-up-forward");
const { buildSouthernShadow } = require("./qdii-southern-shadow");
const { attachNormalizedDrop, LOOKBACK, MULTIPLE } = require("./top-up-normalized-signal");
const { fillTrace } = require("./top-up-burst-study");

const ARMS = ["earliest", "fixedWaitOne", "matchedFrequencyDrop", "normalizedDrop"];
const hash = (v) => digest(JSON.stringify(v));
const EPS = 1e-8;
const nextMonth = (date, day) => {
  const start = new Date(date.slice(0, 7) + "-01");
  start.setUTCMonth(start.getUTCMonth() + 1);
  return start.toISOString().slice(0, 8) + String(day);
};

function scheduleMonthlyExtra(days, start, fundingDay) {
  let next = start.slice(0, 8) + String(fundingDay);
  return days.map((day) => {
    if (day.date < next) return { ...day, deposit: false };
    const scheduled = next;
    next = nextMonth(next, fundingDay);
    if (day.date >= next) throw new Error("Multiple scheduled deposits remap to a single verified dealing day");
    return { ...day, deposit: true, scheduled };
  });
}

function evaluateNormalizedHorizon(days, protocol, model, months) {
  const original = days.filter(({ deposit }) => deposit);
  if (!original.length) return { months, fundedMonths: 0,
    status: days.length ? "awaiting_scheduled_funding" : "awaiting_verified_dealing_days" };
  const desired = original.slice(0, months);
  const mark = desired.length === months ? desired.at(-1).i + protocol.markAfterSessions : Infinity;
  const plan = days.slice(0, Math.min(days.length, mark + 1)).map((day) =>
    day.i <= desired.at(-1).i ? day : { ...day, deposit: false });
  const principalCents = desired.length * model.budgetCents;
  const simulate = (arm, omit = -1) => {
    const trace = fillTrace(plan, model.budgetCents, model, desired.map((row, i) =>
      Number(arm === "fixedWaitOne" || (arm === "matchedFrequencyDrop" && row.previousReturnPercent <= protocol.frequencyControlPercent) ||
        (arm === "normalizedDrop" && i !== omit && row.normalizedDrop))));
    return { principalCents, investedCents: trace.invested, valueCents: trace.markedFundCents + (principalCents - trace.invested) };
  };
  const outcomes = Object.fromEntries(ARMS.map((arm) => [arm, simulate(arm)]));
  const triggers = desired.flatMap((row, i) => row.normalizedDrop ? [{ date: row.date, scheduled: row.scheduled, i }] : []);
  const quarters = new Set(triggers.map(({ scheduled }) => scheduled.slice(0, 4) + ":" +
    Math.floor((Number(scheduled.slice(5, 7)) - 1) / 3)));
  const matched = ARMS.every((arm) => outcomes[arm].investedCents === principalCents);
  const mature = days.length > mark;
  const canScore = mature && matched;
  const edge = (candidate, baseline) => (candidate.valueCents / baseline.valueCents - 1) * 100;
  const versus = (arm) => canScore ? edge(outcomes.normalizedDrop, outcomes[arm]) : null;
  const edgeVsEarliestPercent = versus("earliest"), edgeVsFixedPercent = versus("fixedWaitOne");
  const edgeVsFrequencyMatchedPercent = versus("matchedFrequencyDrop");
  const omissions = canScore ? triggers.map(({ date, i }) => {
    const result = simulate("normalizedDrop", i);
    return { date, edgeVsEarliestPercent: result.investedCents === principalCents ? edge(result, outcomes.earliest) : null };
  }) : [];
  const qualifies = canScore && months === protocol.primaryMonths && edgeVsEarliestPercent + EPS >= protocol.minRelativeEdgePercent &&
    edgeVsFixedPercent > EPS && edgeVsFrequencyMatchedPercent > EPS && quarters.size >= protocol.minTriggerQuarters &&
    omissions.every((row) => row.edgeVsEarliestPercent > EPS);
  return { months, fundedMonths: desired.length, status: !mature ? "provisional" : matched ? "mature" : "unmatched_principal",
    markDate: plan.at(-1).date, triggerQuarters: quarters.size, fundingDates: desired.map(({ date, scheduled }) => ({ date, scheduled })),
    triggeredFundingDates: triggers.map(({ date }) => date), normalizedTriggerOmissions: omissions,
    edgeVsEarliestPercent, edgeVsFixedPercent, edgeVsFrequencyMatchedPercent,
    review: qualifies ? "candidate_for_independent_validation" : "no_adoption", outcomes };
}

function buildSouthernNormalizedForward({ protocol, southern, archive, market, checkedMarket, asOf }) {
  const time = Date.parse(protocol?.frozenAt);
  if (protocol?.version !== 1 || protocol.id !== "qdii-southern-normalized-forward-v1" ||
      protocol.start !== southern.start || protocol.parentProtocolSha256 !== hash(southern) ||
      !Number.isFinite(time) || new Date(time).toISOString() !== protocol.frozenAt ||
      new Date(time + 8 * 3600000).toISOString().slice(0, 10) >= protocol.start ||
      protocol.frozenAt < southern.frozenAt || asOf < protocol.frozenAt ||
      protocol.fundingDayShanghai !== 14 || protocol.volatilitySessions !== LOOKBACK || protocol.multiple !== MULTIPLE ||
      protocol.frequencyControlPercent !== -3.9930707143380983 || protocol.markAfterSessions !== 22 ||
      protocol.horizons?.join(",") !== "12,36,60,120" || protocol.primaryMonths !== 60 ||
      protocol.minRelativeEdgePercent !== 0.5 || protocol.minTriggerQuarters !== 5 ||
      !Array.isArray(archive?.receipts) || archive.firstUnarchived || archive.archivedReceipts !== archive.receipts.length) {
    throw new Error("Invalid frozen normalized-drop protocol or incomplete receipt archive");
  }
  const { receipts } = archive;
  const parent = buildSouthernShadow({ protocol: southern, receipts, asOf, market,
    marketCalendarThrough: checkedMarket.calendarVerifiedThrough, missingMarketCloses: checkedMarket.waitingForConfirmedCloses });
  const nav = new Map(receipts.filter(({ entry }) => entry.kind === "nav").map(({ entry }) => [entry.date, entry.reinvestedNav]));
  const priced = receipts.filter(({ entry }) => entry.kind === "open" && parent.through && entry.date <= parent.through)
    .map(({ entry }) => entry).sort((a, b) => a.date.localeCompare(b.date));
  let priorMonth = "", pending = 0, invested = 0;
  const known = attachNormalizedDrop(priced, market).map((row, i) => {
    const month = row.date.slice(0, 7);
    if (month !== priorMonth) pending += southern.ordinaryCents;
    priorMonth = month;
    const order = Math.min(pending, row.limitCents);
    const ordinary = order >= row.minOrderCents ? order : 0;
    pending -= ordinary;
    invested += ordinary;
    return { ...row, i, nav: nav.get(row.date), headroom: row.limitCents - ordinary };
  });
  if (known.length !== parent.validationDealingDays || invested !== parent.ordinaryDcaModel.investedCents ||
      pending !== parent.ordinaryDcaModel.queuedCents) throw new Error("Normalized analysis must preserve the parent's verified DCA queue");
  const days = scheduleMonthlyExtra(known, protocol.start, protocol.fundingDayShanghai);
  return { protocolId: protocol.id, protocolSha256: hash(protocol), scope: "shadow_only_no_orders", start: protocol.start,
    through: parent.through, status: parent.status, firstMissing: parent.firstMissing,
    validationDealingDays: days.length, parentProtocolSha256: parent.protocolSha256, lastReceiptSha256: parent.lastReceiptSha256,
    horizons: protocol.horizons.map((months) => evaluateNormalizedHorizon(days, protocol, southern, months)) };
}

module.exports = { buildSouthernNormalizedForward, evaluateNormalizedHorizon, scheduleMonthlyExtra };
