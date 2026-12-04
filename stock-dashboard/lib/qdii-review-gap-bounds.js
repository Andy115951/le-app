const { checkPriorClose } = require("./qdii-prior-close");
const { firstReviewSignals } = require("./top-up-trend-study");
const { settleReviewGap } = require("./qdii-review-gap-settlement");

const DAY = 86_400_000;
const SHANGHAI_OFFSET = 8 * 3_600_000;
const shift = (date, days) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
const weekday = (date) => ![0, 6].includes(new Date(date).getUTCDay());

function fill(principal, cap, minimum) {
  const spend = Math.min(principal, cap);
  return spend >= minimum ? spend : 0;
}

function union(...ranges) {
  const present = ranges.filter(Boolean);
  return present.length ? [Math.min(...present.map(([low]) => low)), Math.max(...present.map(([, high]) => high))] : null;
}

function adding(range, amount) {
  return range && range.map((cents) => cents + amount);
}

function afterOpen([low, high], cap, minimum) {
  // The outstanding balance can drop at the minimum order threshold.
  const remainders = [low, high, minimum - 1, minimum].filter((cents) => cents >= low && cents <= high)
    .map((cents) => cents - fill(cents, cap, minimum));
  return [Math.min(...remainders), Math.max(...remainders)];
}

function classifyDifference([low, high], budget, immediate, minimum) {
  if (budget <= immediate || budget < minimum) return "unchanged";
  const threshold = Math.max(immediate + 1, minimum);
  return low >= threshold ? "changed" : high < threshold ? "unchanged" : "uncertain";
}

function buildReviewGapBounds({ firstGap, protocol, southern, market, checkedMarket, calendar, receipts, captureHistory, asOf }) {
  if (!["missing_pre_cutoff_fund_receipt", "prior_official_close_unverified"].includes(firstGap?.reason)) return null;
  const local = new Date(Date.parse(asOf) + SHANGHAI_OFFSET).toISOString();
  const today = local.slice(0, 10);
  const limit = today < calendar.calendarVerifiedThrough ? today : calendar.calendarVerifiedThrough;
  const states = new Map(receipts.filter(({ entry, recordedAt }) =>
    (entry.kind === "open" || entry.kind === "closed") && recordedAt && recordedAt <= asOf).map((receipt) => [receipt.entry.date, receipt]));
  const navs = new Map(receipts.filter(({ entry, recordedAt }) => entry.kind === "nav" && recordedAt && recordedAt <= asOf)
    .map(({ entry }) => [entry.date, entry.reinvestedNav]));
  const signals = firstReviewSignals(market, "history").filter(({ date }) => date >= protocol.firstTriggerUsDate);
  const budget = southern.budgetCents;
  const immediate = budget - Math.floor(budget * protocol.tailPercent / 100);
  const observations = [];
  const openings = [], windows = new Map(), gaps = new Map();
  let segment = 0;
  let month = "", beforeFirstOpen = [0, 0], afterFirstOpen = null, ambiguousThrough = "", index = -1, cursor = 0;
  for (let date = southern.start; date <= limit; date = shift(date, 1)) {
    if (!weekday(date)) continue;
    if (month !== date.slice(0, 7)) {
      beforeFirstOpen = union(beforeFirstOpen, afterFirstOpen);
      afterFirstOpen = null;
      month = date.slice(0, 7);
    }
    const receipt = states.get(date), entry = receipt?.entry;
    if (entry?.kind === "closed") continue;
    const pending = union(adding(beforeFirstOpen, southern.ordinaryCents), afterFirstOpen);
    while (market[index + 1]?.date < date) index++;
    const prior = market[index];
    const checked = receipt && checkPriorClose({ date, asOf: receipt.recordedAt, calendar, actualDate: prior?.date });
    const available = checked?.status === "available" && prior && entry.priorCloseDate === prior.date &&
      entry.priorClose === prior.adjustedClose && !checkedMarket.waitingForConfirmedCloses.some((missing) => missing < date);
    if (!available) {
      // Unknown availability allows either closure or an opening that uses any part of the modeled DCA.
      afterFirstOpen = [0, pending[1]];
      ambiguousThrough = shift(date, -1);
      if (receipt || date !== today || local.slice(11, 16) >= "15:00") gaps.set(segment, date);
      segment++;
      continue;
    }
    const { limitCents, minOrderCents } = entry;
    if (!Number.isSafeInteger(limitCents) || limitCents < 0 || !Number.isSafeInteger(minOrderCents) || minOrderCents <= 0) {
      throw new Error("A verified opening needs gross cap and order minimum for bounds");
    }
    const startIndex = openings.length;
    openings.push({ date, limitCents, minOrderCents, nav: navs.get(date), segment });
    const headroom = [limitCents - fill(pending[1], limitCents, minOrderCents), limitCents - fill(pending[0], limitCents, minOrderCents)];
    beforeFirstOpen = null;
    afterFirstOpen = afterOpen(pending, limitCents, minOrderCents);
    const start = cursor;
    while (signals[cursor]?.date <= prior.date) cursor++;
    if (date <= firstGap.date || cursor === start) continue;
    const hits = signals.slice(start, cursor);
    const base = { date, priorCloseDate: prior.date };
    if (hits.some((hit) => hit.date <= ambiguousThrough)) {
      observations.push({ ...base, status: "first_eligible_opening_uncertain", triggerDates: hits.map((hit) => hit.date) });
      continue;
    }
    const hit = hits.reduce((best, item) => item.level >= best.level ? item : best);
    const identified = { ...base, triggerDate: hit.date, level: hit.level, episode: hit.episode };
    const witness = captureHistory.some(({ status, capturedAt, through }) =>
      status === "verified_saved_inputs" && capturedAt <= receipt.recordedAt && through >= prior.date);
    if (!witness || index < 1) {
      observations.push({ ...identified, status: !witness ? "missing_pre_cutoff_market_capture" : "insufficient_prior_closes" });
      continue;
    }
    const waits = (1 - prior.adjustedClose / market[index - 1].adjustedClose) * 100 >= protocol.knownCloseDropPercent - 1e-8;
    const difference = classifyDifference(headroom, budget, immediate, minOrderCents);
    windows.set(date, { startIndex, segment, startPending: pending });
    observations.push({ ...identified, status: "bounded_after_gap_not_scored", waits,
      headroomLowerCents: headroom[0], headroomUpperCents: headroom[1],
      vsEarliest: waits ? difference : "unchanged", vsFixedOne: waits ? "unchanged" : difference });
  }
  for (const row of observations) {
    const window = windows.get(row.date);
    if (!window) continue;
    const { startIndex, segment, startPending } = window;
    const markAfter = protocol.markAfterSessions;
    const span = openings.slice(startIndex, startIndex + markAfter + 1);
    const firstBreak = span.findIndex((opening) => opening.segment !== segment);
    row.settlement = settleReviewGap({ rows: firstBreak < 0 ? span : span.slice(0, firstBreak),
      markAfter, firstMissing: gaps.get(segment), startPending, southern, waits: row.waits });
  }
  return { scope: "conservative_execution_bounds_no_repaired_receipts_or_scoring", firstGap, observations };
}

module.exports = { buildReviewGapBounds, fill };
