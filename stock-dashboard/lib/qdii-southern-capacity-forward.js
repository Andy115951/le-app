const { digest } = require("./top-up-forward");
const { isDate } = require("./drawdown-vxn-study");
const { indexEvidence } = require("./qdii-southern-shadow");
const { replaySizing, PREMIUM } = require("./qdii-southern-capacity-sizing");
const { replayPlacement } = require("./qdii-southern-capacity-placebo");

const DAY = 86_400_000, EPS = 1e-8;
const START = "2026-12-02", PAYDAYS = [2, 14, 28], HORIZONS = [12, 36, 60, 120], BUDGET = 80000, TAIL = 27;
const timestamp = (v) => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const localDate = (v) => new Date(Date.parse(v) + 8 * 3_600_000).toISOString().slice(0, 10);
const sha = (v) => digest(JSON.stringify(v));

function verifyPrefix({ protocol, southern, receipts, market, checkedMarket, captures, asOf }) {
  const { states, navs } = indexEvidence(southern, receipts, asOf);
  const receiptTimes = new Map(receipts.filter(({ entry }) => entry.kind === "open").map(({ entry, recordedAt }) => [entry.date, recordedAt]));
  const days = [], today = localDate(asOf);
  let firstMissing = null, pending = 0, ordinaryInvestedCents = 0, month = "", cursor = -1;
  for (let time = Date.parse(protocol.start); time < Date.parse(today); time += DAY) {
    const dt = new Date(time);
    if (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) continue;
    const date = dt.toISOString().slice(0, 10), entry = states.get(date);
    const fail = (reason) => ({ date, reason });
    if (!entry) { firstMissing = fail("missing_verified_fund_availability"); break; }
    if (entry.kind === "closed") continue;
    while (market[cursor + 1]?.date < date) cursor++;
    const prior = market[cursor], previous = market[cursor - 1];
    if (date > checkedMarket.calendarVerifiedThrough || checkedMarket.waitingForConfirmedCloses.some((day) => day < date) ||
        !previous || prior.date !== entry.priorCloseDate || prior.adjustedClose !== entry.priorClose) {
      firstMissing = fail("prior_official_closes_not_verified"); break;
    }
    const receiptTime = receiptTimes.get(date);
    const witness = captures.find(({ through, capturedAt }) => through >= prior.date && capturedAt <= receiptTime);
    if (!witness) { firstMissing = fail("missing_market_capture_before_open_receipt"); break; }
    const nav = navs.get(date);
    if (!(nav > 0)) { firstMissing = fail("awaiting_published_nav"); break; }
    if (date.slice(0, 7) !== month) { pending += southern.ordinaryCents; month = date.slice(0, 7); }
    const request = Math.min(pending, entry.limitCents);
    const ordinary = request >= entry.minOrderCents ? request : 0;
    pending -= ordinary;
    ordinaryInvestedCents += ordinary;
    days.push({ date, nav, headroom: entry.limitCents - ordinary, minOrderCents: entry.minOrderCents,
      priorCloseDate: prior.date, bucket: prior.adjustedClose / previous.adjustedClose - 1 <= -0.02 + 1e-10 ? "drop" : "other" });
  }
  return { days, firstMissing, ordinaryInvestedCents, ordinaryUnspentCents: pending };
}

function arrivals(days, start, payday, count) {
  let cursor = 0;
  const positions = [], base = new Date(start);
  for (let i = 0; i < count; i++) {
    const nominal = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + i, payday)).toISOString().slice(0, 10);
    while (days[cursor]?.date < nominal) cursor++;
    if (!days[cursor]) break;
    if (positions.at(-1) === cursor) throw new Error("The trial needs distinct verified monthly dealing dates");
    positions.push(cursor);
  }
  return positions;
}

function evaluateHorizon(days, protocol, model, months) {
  const phases = protocol.paydays.map((payday) => ({ payday, positions: arrivals(days, protocol.start, payday, months) }));
  const full = phases.every(({ positions }) => positions.length === months);
  const markIndex = full ? Math.max(...phases.map(({ positions }) => positions.at(-1))) + protocol.markAfterSessions : Infinity;
  const mature = markIndex < days.length;
  const mark = mature ? days[markIndex].date : null;
  const paydays = Object.fromEntries(phases.map(({ payday, positions }) => {
    const fundedMonths = positions.length;
    if (!mature) return [payday, { status: "provisional", fundedMonths, versusEarliestPercent: null }];
    const anchors = new Set(positions);
    const plan = days.slice(0, markIndex + 1).map((day, i) => ({ ...day, deposit: anchors.has(i) }));
    const budget = protocol.lotCents, principal = fundedMonths * budget, fee = 1 + model.purchaseFeeBps / 10000;
    const earliest = replaySizing(plan, budget, model, {}, -1);
    const fixed = replaySizing(plan, budget, model, { gated: true, fixedHalf: true }, -1);
    const signal = replaySizing(plan, budget, model, { gated: true, percent: 50 }, -1);
    if ([earliest, fixed, signal].some(({ deployed }) => deployed !== principal)) {
      return [payday, { status: "unmatched_principal", fundedMonths, versusEarliestPercent: null }];
    }
    const edge = (r) => {
      const moved = r.fills.reduce((acc, fill, i) => acc + Math.max(0, fill - earliest.fills[i]) / (fee * plan[i].nav), 0);
      return 100 * (r.units - earliest.units - moved * PREMIUM / (10000 + PREMIUM)) / earliest.units;
    };
    const signalEdge = edge(signal), fixedEdge = edge(fixed);
    const placement = replayPlacement(plan, budget, model, { includeMisses: false });
    const observed = placement.scenarios[0];
    if (observed && Math.abs(observed.signalEdgePercent - signalEdge) > EPS) throw new Error("Forward signal must match full execution");
    const strict = observed?.controls.sameYearAndExposure;
    const origin = new Map(positions.map((i) => [plan[i].date, plan[i].priorCloseDate]));
    const dates = [...new Set((observed?.waits ?? []).map((day) => origin.get(day)))];
    const cancelled = dates.map((date) => {
      const alternative = replaySizing(plan.map((row) => row.priorCloseDate === date ? { ...row, bucket: "other" } : row),
        budget, model, { gated: true, percent: 50 }, -1);
      return alternative.deployed === principal ? edge(alternative) : null;
    });
    return [payday, { status: "mature", fundedMonths, effectiveWaits: signal.effective, principalCents: principal,
      versusEarliestPercent: signalEdge, versusFixedHalfPoints: signalEdge - fixedEdge,
      versusMatchedBlindPoints: strict?.gainVsBlindPoints ?? null, matchedBlindStatus: strict?.status ?? placement.status,
      distinctSignalCloses: dates.length,
      worstSingleSignalCancellationPercent: cancelled.length && cancelled.every(Number.isFinite) ? Math.min(...cancelled) : null }];
  }));
  const qualifies = mature && months === protocol.primaryMonths && Object.values(paydays).every((p) =>
    p.status === "mature" && p.versusEarliestPercent + EPS >= protocol.minEdgePercent && p.versusFixedHalfPoints > EPS &&
    p.versusMatchedBlindPoints > EPS && p.distinctSignalCloses >= protocol.minDistinctSignalCloses &&
    p.worstSingleSignalCancellationPercent > EPS);
  return { months, mark, status: !mature ? "provisional" : "ended",
    review: qualifies ? "candidate_for_independent_validation" : "no_adoption", paydays };
}

function buildCapacityForward({ protocol, southern, archive, market, checkedMarket, captures, asOf }) {
  if (protocol?.id !== "qdii-southern-capacity-forward-v1" || protocol.version !== 1 || protocol.parentProtocolSha256 !== sha(southern) ||
      !timestamp(protocol.frozenAt) || !timestamp(asOf) || asOf < protocol.frozenAt || protocol.frozenAt < southern.frozenAt ||
      protocol.start !== START || localDate(protocol.frozenAt) >= START ||
      protocol.paydays?.join() !== PAYDAYS.join() || protocol.horizons?.join() !== HORIZONS.join() ||
      protocol.lotCents !== BUDGET || protocol.markAfterSessions !== TAIL || protocol.dropPercent !== 2 || protocol.capacityHoldPercent !== 50 ||
      protocol.premiumBps !== PREMIUM || protocol.primaryMonths !== 60 || protocol.minEdgePercent !== 0.5 || protocol.minDistinctSignalCloses !== 5 ||
      !Array.isArray(archive?.receipts) || archive.firstUnarchived || archive.archivedReceipts !== archive.receipts.length ||
      !Array.isArray(market) || !isDate(checkedMarket?.calendarVerifiedThrough) || !Array.isArray(checkedMarket.waitingForConfirmedCloses) ||
      !Array.isArray(captures) || captures.some(({ capturedAt, through, hash }, i) => !timestamp(capturedAt) || capturedAt > asOf ||
        !isDate(through) || !/^[a-f0-9]{64}$/.test(hash) || i && (capturedAt <= captures[i - 1].capturedAt || through <= captures[i - 1].through))) {
    throw new Error("Use the frozen capacity-aware protocol and source-verified evidence");
  }
  const { days, firstMissing, ordinaryInvestedCents, ordinaryUnspentCents } = verifyPrefix({
    protocol, southern, receipts: archive.receipts, market, checkedMarket, captures, asOf
  });
  return { scope: "separate_verified_forward_shadow_no_orders_or_automatic_adoption", protocolSha256: sha(protocol),
    status: localDate(asOf) < START ? "awaiting_start" : firstMissing ? "incomplete_evidence" :
      days.length ? "recorded" : "awaiting_verified_dealing_days",
    start: START, through: days.at(-1)?.date ?? null, firstMissing, cutoffVerifiedDealingDays: days.length,
    ordinaryInvestedCents, ordinaryUnspentCents, authorizesChange: false,
    horizons: HORIZONS.map((n) => evaluateHorizon(days, protocol, southern, n)) };
}

module.exports = { buildCapacityForward, evaluateHorizon };
