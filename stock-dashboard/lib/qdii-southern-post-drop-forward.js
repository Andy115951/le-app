const { digest } = require("./top-up-forward");
const { buildSouthernShadow } = require("./qdii-southern-shadow");
const { fillTrace } = require("./top-up-burst-study");

const ARMS = ["earliest", "fixedWaitOne", "postDropWaitOne"];
const hash = (v) => digest(JSON.stringify(v));

function evaluateShortWait(days, protocol, model, months) {
  const deposits = days.filter(({ deposit }) => deposit);
  const markIndex = (deposits[months - 1]?.i ?? Infinity) + protocol.markAfterSessions;
  const plan = days.slice(0, Math.min(markIndex + 1, days.length)).map((day) =>
    day.i < (deposits[months]?.i ?? Infinity) ? day : { ...day, deposit: false });
  if (!plan.length) return { months, status: "awaiting_verified_dealing_days", fundedMonths: 0 };
  const funded = plan.filter(({ deposit }) => deposit);
  const principalCents = model.budgetCents * funded.length;
  const isDrop = (day) => day.priorReturnPercent <= -protocol.dropPercent + 1e-8;
  const outcomes = Object.fromEntries(ARMS.map((name) => {
    const trace = fillTrace(plan, model.budgetCents, model, funded.map((day) =>
      Number(name === "fixedWaitOne" || (name === "postDropWaitOne" && isDrop(day)))));
    return [name, { principalCents, investedCents: trace.invested, unspentCashCents: principalCents - trace.invested,
      valueCents: trace.markedFundCents + principalCents - trace.invested }];
  }));
  const settled = ARMS.every((arm) => outcomes[arm].investedCents === principalCents);
  const mature = days.length > markIndex;
  const scored = settled && mature;
  const versus = (key) => scored ? (outcomes.postDropWaitOne.valueCents / outcomes[key].valueCents - 1) * 100 : null;
  const edgeVsEarliestPercent = versus("earliest"), edgeVsFixedPercent = versus("fixedWaitOne");
  const review = scored && months === protocol.primaryMonths && edgeVsEarliestPercent >= protocol.minRelativeEdgePercent &&
    edgeVsFixedPercent > 1e-8 ? "candidate_for_independent_validation" : "no_adoption";
  return { months, status: !mature ? "provisional" : settled ? "mature" : "unmatched_principal",
    fundedMonths: funded.length, markDate: plan.at(-1).date,
    triggeredFundingDates: funded.filter(isDrop).map(({ date }) => date),
    edgeVsEarliestPercent, edgeVsFixedPercent, review, outcomes };
}

function buildSouthernPostDropForward({ protocol, southern, archive, market, checkedMarket, asOf }) {
  if (protocol?.id !== "qdii-southern-post-drop-shadow-v1" || protocol.version !== 1 ||
      protocol.parentProtocolSha256 !== hash(southern) || protocol.start !== southern.start ||
      typeof protocol.frozenAt !== "string" || new Date(protocol.frozenAt).toISOString() !== protocol.frozenAt ||
      new Date(Date.parse(protocol.frozenAt) + 8 * 3600000).toISOString().slice(0, 10) >= protocol.start ||
      protocol.frozenAt < southern.frozenAt || asOf < protocol.frozenAt ||
      protocol.horizons?.join(",") !== "12,36,60,120" || protocol.primaryMonths !== 60 ||
      protocol.dropPercent !== 2 || protocol.markAfterSessions !== 27 || protocol.minRelativeEdgePercent !== 0.5 ||
      !archive || archive.firstUnarchived || archive.archivedReceipts !== archive.receipts?.length) {
    throw new Error("Invalid frozen post-drop protocol or incomplete strict receipt archive");
  }
  const { receipts } = archive;
  const base = buildSouthernShadow({ protocol: southern, receipts, asOf, market,
    marketCalendarThrough: checkedMarket.calendarVerifiedThrough, missingMarketCloses: checkedMarket.waitingForConfirmedCloses });
  const marks = new Map(receipts.filter(({ entry }) => entry.kind === "nav").map(({ entry }) => [entry.date, entry.reinvestedNav]));
  const marketIndex = new Map(market.map(({ date }, i) => [date, i]));
  const open = receipts.filter(({ entry }) => entry.kind === "open" && base.through && entry.date <= base.through)
    .map(({ entry }) => entry).sort((a, b) => a.date.localeCompare(b.date));
  let lastMonth = "", ordinaryPending = 0, ordinaryInvestedCents = 0;
  const days = open.map(({ date, limitCents, minOrderCents, priorCloseDate }, i) => {
    const month = date.slice(0, 7);
    const deposit = month !== lastMonth;
    if (deposit) ordinaryPending += southern.ordinaryCents;
    lastMonth = month;
    const request = Math.min(ordinaryPending, limitCents);
    const ordinary = request >= minOrderCents ? request : 0;
    ordinaryPending -= ordinary;
    ordinaryInvestedCents += ordinary;
    const prior = marketIndex.get(priorCloseDate);
    if (!(prior >= 1)) throw new Error("Post-drop replay needs two verified closes before dealing");
    return { date, i, deposit, minOrderCents, nav: marks.get(date), headroom: limitCents - ordinary,
      priorReturnPercent: (market[prior].adjustedClose / market[prior - 1].adjustedClose - 1) * 100 };
  });
  if (days.length !== base.validationDealingDays || ordinaryPending !== base.ordinaryDcaModel.queuedCents ||
      ordinaryInvestedCents !== base.ordinaryDcaModel.investedCents) {
    throw new Error("Post-drop inputs do not reconcile to the frozen Southern parent queue");
  }
  return { protocolId: protocol.id, protocolSha256: hash(protocol), scope: "shadow_only_no_orders", start: protocol.start,
    through: base.through, status: base.status, firstMissing: base.firstMissing, validationDealingDays: days.length,
    parentProtocolSha256: base.protocolSha256, lastReceiptSha256: base.lastReceiptSha256,
    horizons: protocol.horizons.map((months) => evaluateShortWait(days, protocol, southern, months)) };
}

module.exports = { buildSouthernPostDropForward, evaluateShortWait };
