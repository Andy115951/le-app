const { buildSouthernShadow } = require("./qdii-southern-shadow");
const { fillTrace } = require("./top-up-burst-study");
const { digest } = require("./top-up-forward");
const { isDate } = require("./drawdown-vxn-study");

const DAYS = [1, 14, 28], LEVELS = [7.5, 10], WAIT = 22, BUFFER = 5, LOOKBACK = 252;
const HORIZONS = [12, 36, 60, 120], ROTATIONS = [1, 3, 5, 7, 11], EPS = 1e-8;
const sha = (x) => digest(JSON.stringify(x));
const timestamp = (s) => typeof s === "string" && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
const shanghai = (s) => new Date(Date.parse(s) + 8 * 3_600_000).toISOString().slice(0, 10);

function verifiedDepthPrefix({ entries, market, captures }) {
  const closeByDate = new Map(market.map(({ date }, i) => [date, i]));
  const days = [];
  let firstMissing = null;
  for (const day of entries) {
    const last = closeByDate.get(day.priorCloseDate);
    const witness = captures.find(({ through, capturedAt }) => through >= day.priorCloseDate && capturedAt <= day.recordedAt);
    if (!witness || !Number.isInteger(last) || last < LOOKBACK - 1) {
      firstMissing = { date: day.date, reason: witness ? "needs_252_prior_closes" : "missing_pre_cutoff_market_capture" };
      break;
    }
    const peak = Math.max(...market.slice(last - LOOKBACK + 1, last + 1).map(({ adjustedClose }) => adjustedClose));
    days.push({ ...day, depth: 100 * (1 - market[last].adjustedClose / peak), captureSha256: witness.hash });
  }
  return { days, firstMissing };
}

function scheduledArrivals(days, start, payday) {
  if (!days.length) return [];
  let index = 0;
  const list = [];
  const day = String(payday).padStart(2, "0");
  for (const month = new Date(start); ; month.setUTCMonth(month.getUTCMonth() + 1)) {
    const target = month.toISOString().slice(0, 8) + day;
    while (days[index]?.date < target) index++;
    if (!days[index]) return list;
    if (list.at(-1)?.index === index) throw new Error("Two monthly arrivals cannot use the same verified dealing day");
    list.push({ scheduled: target, date: days[index].date, index });
  }
}

function rotatedWaits(lags) {
  const seen = new Set([lags.join(",")]);
  return ROTATIONS.flatMap((shift) => {
    const shifted = lags.map((_, i) => lags[(i + shift) % lags.length]);
    const key = shifted.join(",");
    if (seen.has(key)) return [];
    seen.add(key);
    return [shifted];
  });
}

function evaluateLane(days, arrivals, markIndex, model, scoreable) {
  if (!arrivals.length) return { fundedMonths: 0, status: "awaiting_scheduled_funding" };
  const plan = days.slice(0, markIndex + 1);
  const indices = new Set(arrivals.map(({ index }) => index));
  const deposits = plan.map((row, i) => ({ ...row, i, deposit: indices.has(i) }));
  const principal = arrivals.length * model.budgetCents;
  const simulate = (lags) => fillTrace(deposits, model.budgetCents, model, lags);
  const early = simulate();
  const fixed = simulate(arrivals.map(() => WAIT));
  const edge = (a, b) => 100 * (a.markedFundCents / b.markedFundCents - 1);
  const results = Object.fromEntries(LEVELS.map((level) => {
    const lags = arrivals.map(({ index }) => {
      const hit = plan.slice(index, index + WAIT).findIndex(({ depth }) => depth >= level - EPS);
      return hit < 0 ? WAIT : hit;
    });
    const signal = simulate(lags);
    const compare = scoreable && [early, fixed, signal].every(({ invested }) => invested === principal);
    const placebos = compare ? rotatedWaits(lags).map(simulate) : [];
    const completePlacebos = placebos.length > 0 && placebos.every(({ invested }) => invested === principal);
    const quarter = (date) => date.slice(0, 4) + ":" + Math.floor((Number(date.slice(5, 7)) - 1) / 3);
    const triggerQuarters = new Set(arrivals.filter((_, i) => lags[i] < WAIT).map(({ scheduled }) => quarter(scheduled))).size;
    const omissions = compare ? lags.flatMap((lag, omit) => !lag ? [] :
      [simulate(lags.map((value, i) => omit === i ? 0 : value))]) : [];
    return [level, { investedCents: signal.invested,
      triggeredBeforeDeadline: lags.filter((lag) => lag < WAIT).length, triggerQuarters,
      versusEarliestPercent: compare ? edge(signal, early) : null,
      versusFixedPercent: compare ? edge(signal, fixed) : null,
      neutralSchedules: placebos.length,
      versusBestNeutralPercent: completePlacebos ? Math.min(...placebos.map((r) => edge(signal, r))) : null,
      worstSingleCancellationPercent: omissions.length && omissions.every(({ invested }) => invested === principal)
        ? Math.min(...omissions.map((r) => edge(r, early))) : null }];
  }));
  return { fundedMonths: arrivals.length, status: !scoreable ? "provisional" :
    Object.values(results).every(({ versusEarliestPercent }) => Number.isFinite(versusEarliestPercent)) ? "mature" : "unmatched_principal",
    principalCents: principal, fundingDates: arrivals.map(({ index, ...item }) => item), thresholds: results };
}

function candidateStatus(paydays, level, months) {
  const results = DAYS.map((day) => paydays[day]?.thresholds?.[level]);
  return months === 60 && DAYS.every((day) => paydays[day]?.status === "mature") &&
    results.every((r) => r && Number.isFinite(r.versusEarliestPercent) &&
    r.versusEarliestPercent + EPS >= 0.5 && r.versusFixedPercent > EPS && r.versusBestNeutralPercent > EPS &&
    r.worstSingleCancellationPercent > EPS && r.triggerQuarters >= 5)
    ? "candidate_for_independent_validation" : "no_adoption";
}

function evaluateHorizon(days, protocol, model, months) {
  const plans = Object.fromEntries(DAYS.map((day) => [day, scheduledArrivals(days, protocol.start, day).slice(0, months)]));
  const allFunded = Object.values(plans).every((list) => list.length === months);
  const needed = allFunded ? Math.max(...Object.values(plans).map((list) => list.at(-1).index)) + WAIT + BUFFER : Infinity;
  const canScore = days.length > needed;
  const markIndex = Math.min(days.length - 1, needed);
  const paydays = Object.fromEntries(DAYS.map((day) => [day, evaluateLane(days, plans[day], markIndex, model, canScore)]));
  return { months, mark: days[markIndex]?.date ?? null, allPhasesFunded: allFunded, maturity: canScore ? "ended" : "provisional",
    paydays, candidates: Object.fromEntries(LEVELS.map((level) => [level, candidateStatus(paydays, level, months)])) };
}

function buildSouthernPullbackForward({ protocol, southern, archive, market, checkedMarket, captures, asOf }) {
  if (protocol?.version !== 1 || protocol.id !== "qdii-southern-pullback-shadow-v1" || protocol.start !== southern.start ||
      protocol.parentProtocolSha256 !== sha(southern) || !timestamp(protocol.frozenAt) || !timestamp(asOf) ||
      protocol.frozenAt < southern.frozenAt || asOf < protocol.frozenAt || shanghai(protocol.frozenAt) >= protocol.start ||
      protocol.paydays?.join(",") !== DAYS.join(",") || protocol.levels?.join(",") !== LEVELS.join(",") ||
      protocol.horizons?.join(",") !== HORIZONS.join(",") || protocol.blindRotations?.join(",") !== ROTATIONS.join(",") ||
      protocol.lookback !== LOOKBACK || protocol.tailWait !== WAIT || protocol.settlementBuffer !== BUFFER ||
      protocol.primaryMonths !== 60 || protocol.minEdgePercent !== 0.5 || protocol.minTriggerQuarters !== 5 ||
      !Array.isArray(archive?.receipts) || archive.firstUnarchived || archive.archivedReceipts !== archive.receipts.length ||
      !Array.isArray(captures) || captures.some(({ capturedAt, through, hash }, i) => !timestamp(capturedAt) ||
        capturedAt > asOf || !isDate(through) || !/^[0-9a-f]{64}$/.test(hash) ||
        (i && (capturedAt <= captures[i - 1].capturedAt || through <= captures[i - 1].through)))) {
    throw new Error("Invalid frozen pullback protocol or verified input archive");
  }
  const { receipts } = archive;
  const base = buildSouthernShadow({ protocol: southern, receipts, asOf, market,
    marketCalendarThrough: checkedMarket.calendarVerifiedThrough, missingMarketCloses: checkedMarket.waitingForConfirmedCloses });
  const marks = new Map(receipts.filter(({ entry }) => entry.kind === "nav").map(({ entry }) => [entry.date, entry.reinvestedNav]));
  const opens = receipts.filter(({ entry }) => entry.kind === "open" && base.through && entry.date <= base.through);
  let previousMonth = "", pending = 0, ordinaryInvested = 0;
  const entries = opens.map(({ entry, recordedAt }) => {
    const { date, minOrderCents, limitCents, priorCloseDate } = entry;
    const month = date.slice(0, 7);
    if (month !== previousMonth) pending += southern.ordinaryCents;
    previousMonth = month;
    const requested = Math.min(pending, limitCents), ordinary = requested >= minOrderCents ? requested : 0;
    pending -= ordinary;
    ordinaryInvested += ordinary;
    return { date, nav: marks.get(date), headroom: limitCents - ordinary, minOrderCents, priorCloseDate, recordedAt };
  });
  if (entries.length !== base.validationDealingDays || pending !== base.ordinaryDcaModel.queuedCents ||
      ordinaryInvested !== base.ordinaryDcaModel.investedCents) throw new Error("Pullback inputs must reproduce the frozen DCA queue");
  const { days, firstMissing } = verifiedDepthPrefix({ entries, market, captures });
  return { scope: "separate_forward_shadow_report_no_orders_no_automatic_adoption", protocolSha256: sha(protocol),
    start: protocol.start, status: firstMissing ? "incomplete_cutoff_evidence" : base.status, through: days.at(-1)?.date ?? null,
    firstMissing: firstMissing ?? base.firstMissing, parentVerifiedDealingDays: base.validationDealingDays,
    cutoffVerifiedDealingDays: days.length, horizons: HORIZONS.map((n) => evaluateHorizon(days, protocol, southern, n)) };
}

module.exports = { buildSouthernPullbackForward, verifiedDepthPrefix, evaluateHorizon, candidateStatus };
