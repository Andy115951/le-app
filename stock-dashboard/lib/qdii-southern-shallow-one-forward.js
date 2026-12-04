const { buildSouthernShadow } = require("./qdii-southern-shadow");
const { verifiedDepthPrefix } = require("./qdii-southern-pullback-forward");
const { fillTrace } = require("./top-up-burst-study");
const { digest } = require("./top-up-forward");
const { isDate } = require("./drawdown-vxn-study");

const PAYDAYS = [1, 14, 28], HORIZONS = [12, 36, 60, 120], CONTROLS = [0, 1, 2, 3, 22];
const ROTATIONS = [1, 3, 5, 7, 11], DEADLINE = 22, MARK_DELAY = 27, EPS = 1e-8;
const sha = (value) => digest(JSON.stringify(value));
const timestamp = (s) => typeof s === "string" && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
const localDate = (s) => new Date(Date.parse(s) + 8 * 3_600_000).toISOString().slice(0, 10);

function monthlyArrivals(days, start, payday, months) {
  let index = 0;
  const nominalDay = String(payday).padStart(2, "0");
  return Array.from({ length: months }, (_, i) => {
    const month = new Date(start);
    month.setUTCMonth(month.getUTCMonth() + i);
    const scheduled = month.toISOString().slice(0, 8) + nominalDay;
    while (days[index]?.date < scheduled) index++;
    return days[index] ? { scheduled, date: days[index].date, index } : null;
  }).filter(Boolean);
}

function rotations(lags) {
  const seen = new Set([lags.join(",")]);
  return ROTATIONS.flatMap((offset) => {
    const shifted = lags.map((_, i) => lags[(i + offset) % lags.length]);
    const signature = shifted.join(",");
    if (seen.has(signature)) return [];
    seen.add(signature);
    return [shifted];
  });
}

function priceLane(days, arrivals, model, mature) {
  if (!mature) return { status: "provisional", fundedMonths: arrivals.length };
  const scheduled = new Set(arrivals.map(({ index }) => index));
  if (scheduled.size !== arrivals.length) throw new Error("Each nominal lot needs a distinct verified dealing day");
  const principalCents = arrivals.length * model.budgetCents;
  const trace = days.map((row, i) => ({ ...row, i, deposit: scheduled.has(i) }));
  const price = (lags) => fillTrace(trace, model.budgetCents, model, lags);
  const lags = arrivals.map(({ index }) => {
    const hit = days.slice(index, index + DEADLINE).findIndex(({ depth }) => depth + EPS >= 1);
    return hit < 0 ? DEADLINE : hit;
  });
  const controls = CONTROLS.map((lag) => price(arrivals.map(() => lag)));
  const signal = price(lags);
  const neutral = rotations(lags).map(price);
  const cancellations = lags.flatMap((lag, index) => lag ? [price(lags.map((value, i) => i === index ? 0 : value))] : []);
  const matched = [signal, ...controls, ...neutral, ...cancellations].every(({ invested }) => invested === principalCents);
  const edge = (reference, candidate = signal) => (candidate.markedFundCents / reference.markedFundCents - 1) * 100;
  const quarters = new Set(arrivals.filter((_, i) => lags[i] > 0 && lags[i] < DEADLINE).map(({ scheduled }) =>
    scheduled.slice(0, 4) + ":" + Math.floor((Number(scheduled.slice(5, 7)) - 1) / 3))).size;
  return { status: matched ? "mature" : "unmatched_principal", fundedMonths: arrivals.length, principalCents,
    waits: lags.filter(Boolean).length, earlyDelayedTriggerQuarters: quarters, rotations: neutral.length,
    versusEarliestPercent: matched ? edge(controls[0]) : null,
    versusBestFixedWaitPercent: matched ? Math.min(...controls.slice(1).map((ref) => edge(ref))) : null,
    versusBestRotationPercent: matched && neutral.length ? Math.min(...neutral.map((ref) => edge(ref))) : null,
    edgeWithoutBestWaitPercent: matched && cancellations.length ? Math.min(...cancellations.map((value) => edge(controls[0], value))) : null };
}

function shallowReviewStatus(months, paydays) {
  return months === 60 && PAYDAYS.every((day) => {
    const row = paydays[day];
    return row?.status === "mature" && Number.isFinite(row.versusEarliestPercent) && row.versusEarliestPercent + EPS >= 0.5 &&
      row.versusBestFixedWaitPercent > EPS && row.versusBestRotationPercent > EPS &&
      row.edgeWithoutBestWaitPercent > EPS && row.earlyDelayedTriggerQuarters >= 5;
  }) ? "candidate_for_independent_review" : "no_adoption";
}

function scoreShallowOneHorizon(days, start, model, months) {
  const byPayday = Object.fromEntries(PAYDAYS.map((payday) => [payday, monthlyArrivals(days, start, payday, months)]));
  const full = Object.values(byPayday).every((arrivals) => arrivals.length === months);
  const markIndex = full ? Math.max(...Object.values(byPayday).map((arrivals) => arrivals.at(-1).index)) + MARK_DELAY : Infinity;
  const mature = days.length > markIndex;
  const paydays = Object.fromEntries(PAYDAYS.map((day) => [day, priceLane(days.slice(0, markIndex + 1), byPayday[day], model, mature)]));
  return { months, commonMark: mature ? days[markIndex].date : null, paydays, review: shallowReviewStatus(months, paydays) };
}

function buildSouthernShallowOneForward({ protocol, southern, archive, market, checkedMarket, captures, asOf }) {
  if (protocol?.version !== 1 || protocol.id !== "qdii-southern-shallow-one-shadow-v1" ||
      protocol.start !== southern.start || protocol.parentProtocolSha256 !== sha(southern) ||
      !timestamp(protocol.frozenAt) || !timestamp(asOf) || asOf < protocol.frozenAt ||
      protocol.frozenAt < southern.frozenAt || localDate(protocol.frozenAt) >= protocol.start ||
      protocol.paydays?.join() !== PAYDAYS.join() || protocol.horizons?.join() !== HORIZONS.join() ||
      protocol.fixedControls?.join() !== CONTROLS.join() || protocol.rotations?.join() !== ROTATIONS.join() ||
      protocol.drawdownPercent !== 1 || protocol.lookback !== 252 || protocol.tailWait !== DEADLINE || protocol.markDelay !== MARK_DELAY ||
      protocol.primaryMonths !== 60 || protocol.minEdgePercent !== 0.5 || protocol.minimumDelayedTriggerQuarters !== 5 ||
      !Array.isArray(archive?.receipts) || archive.firstUnarchived || archive.archivedReceipts !== archive.receipts.length ||
      !Array.isArray(captures) || captures.some(({ capturedAt, through, hash }, i) =>
        !timestamp(capturedAt) || capturedAt > asOf || !isDate(through) ||
        !/^[0-9a-f]{64}$/.test(hash) || (i && (capturedAt <= captures[i - 1].capturedAt || through <= captures[i - 1].through)))) {
    throw new Error("Require the frozen shallow-one protocol and verified sources");
  }
  const { receipts } = archive;
  const base = buildSouthernShadow({ protocol: southern, receipts, asOf, market,
    marketCalendarThrough: checkedMarket.calendarVerifiedThrough, missingMarketCloses: checkedMarket.waitingForConfirmedCloses });
  const marks = new Map(receipts.filter(({ entry }) => entry.kind === "nav").map(({ entry }) => [entry.date, entry.reinvestedNav]));
  let previousMonth = "", pending = 0, invested = 0;
  const entries = receipts.filter(({ entry }) => entry.kind === "open" && base.through && entry.date <= base.through)
    .map(({ recordedAt, entry }) => {
      const { date, limitCents, minOrderCents, priorCloseDate } = entry, month = date.slice(0, 7);
      if (month !== previousMonth) pending += southern.ordinaryCents;
      previousMonth = month;
      const ready = Math.min(limitCents, pending), filled = ready >= minOrderCents ? ready : 0;
      pending -= filled;
      invested += filled;
      return { recordedAt, date, nav: marks.get(date), headroom: limitCents - filled, minOrderCents, priorCloseDate };
    });
  if (entries.length !== base.validationDealingDays || pending !== base.ordinaryDcaModel.queuedCents ||
      invested !== base.ordinaryDcaModel.investedCents) throw new Error("Shallow-one must reproduce the frozen ordinary fills");
  const { days, firstMissing } = verifiedDepthPrefix({ entries, market, captures });
  return { scope: "exploratory_forward_shadow_shared_southern_sources_no_orders_no_automatic_adoption",
    protocolSha256: sha(protocol), start: protocol.start, status: firstMissing ? "incomplete_cutoff_evidence" : base.status,
    through: days.at(-1)?.date ?? null, firstMissing: firstMissing ?? base.firstMissing, verifiedDealingDays: days.length,
    horizons: HORIZONS.map((months) => scoreShallowOneHorizon(days, protocol.start, southern, months)) };
}

module.exports = { buildSouthernShallowOneForward, scoreShallowOneHorizon, shallowReviewStatus };
