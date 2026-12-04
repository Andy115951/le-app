const { isDate } = require("./drawdown-vxn-study");
const { checkPriorClose } = require("./qdii-prior-close");

const SHARE = "021000";
const SOURCE = "https://www.nffund.com/nfwebApi/customer/subscriptionAndRedemptionStatus";
const EFFECTIVE_LIMIT = /\u81ea(\d{4})\u5e74(\d{1,2})\u6708(\d{1,2})\u65e5\u8d77[,\uff0c]\s*\u672c\u57fa\u91d1I\u7c7b\u4efd\u989d\u7684\u5927\u989d\u7533\u8d2d[\uff08(]\u542b\u5b9a\u6295\u548c\u8f6c\u6362\u8f6c\u5165[\uff09)]\u9650\u989d\u8c03\u6574\u4e3a(\d+(?:\.\d{1,2})?)\u5143[\u3002;]/gu;
const OTHER_RESTRICTION = /\u9650\u989d|\u9650\u5236|\u76f4\u9500|\u4e07\u5143|\u7533\u8d2d.{0,40}\d/;
const pad = (value) => String(value).padStart(2, "0");
const localDate = (time) => new Date(Date.parse(time) + 8 * 3_600_000).toISOString();
const marketDay = (day) => [1, 2, 3, 4, 5].includes(new Date(day).getUTCDay());

function makeDate(year, month, day) {
  const date = `${year}-${pad(month)}-${pad(day)}`;
  return isDate(date) ? date : null;
}

function extractSouthernStatus(snapshot) {
  const { code, data } = snapshot ?? {};
  const stamp = /^(\d{4})\u5e74(\d{1,2})\u6708(\d{1,2})\u65e5$/.exec(data?.currentDate ?? "");
  const publishedOn = stamp && makeDate(...stamp.slice(1));
  if (code !== "ETS-5BP00000" || !publishedOn || !Array.isArray(data?.fundlist)) {
    throw new Error("Invalid Southern public status response or source date");
  }
  const rows = data.fundlist.filter((row) => row?.fundCode === SHARE);
  if (rows.length !== 1) throw new Error("Expected exactly one Southern I 021000 row");
  const row = rows[0];
  const availability = String(row.transactionState) === "10" ? "offering_only" :
    String(row.sgStatus) === "1" ? "advertised_open" :
      String(row.sgStatus) === "0" ? "advertised_suspended" : "unknown";
  const remark = typeof row.remark === "string" ? row.remark.replace(/\s+/g, "") : "";
  const matches = [...remark.matchAll(EFFECTIVE_LIMIT)];
  const action = matches.length === 1 ? matches[0] : null;
  const effectiveOn = action && makeDate(...action.slice(1, 4));
  const parsedCents = action && Math.round(Number(action[4]) * 100);
  const unambiguous = action && effectiveOn && effectiveOn <= publishedOn &&
    Number.isSafeInteger(parsedCents) && parsedCents > 0 && !OTHER_RESTRICTION.test(remark.replace(action[0], ""));
  return { shareCode: SHARE, source: SOURCE, publishedOn, availability,
    publicLimitCents: availability === "advertised_open" && unambiguous ? parsedCents : null,
    limitEffectiveOn: availability === "advertised_open" && unambiguous ? effectiveOn : null };
}

function readSouthernStatusBytes(bytes) {
  let snapshot;
  try { snapshot = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new Error("Southern quota evidence must be the original public status JSON"); }
  return extractSouthernStatus(snapshot);
}

function assertSouthernOpenQuota(status, entry) {
  if (entry.kind !== "open" || entry.shareCode !== SHARE || status.publishedOn !== entry.date ||
      status.availability !== "advertised_open" || status.publicLimitCents === null ||
      status.publicLimitCents !== entry.limitCents) {
    throw new Error("Southern open evidence does not match the same-day official I-class status and quota");
  }
}

function buildSouthernPreflight({ protocol, asOf, snapshot, market, checkedMarket, review, confirmedClosures = [] }) {
  if (protocol?.shareCode !== SHARE || !isDate(protocol.start) || !Array.isArray(market) ||
      !checkedMarket || !Array.isArray(checkedMarket.waitingForConfirmedCloses) || !isDate(checkedMarket.calendarVerifiedThrough)) {
    throw new Error("Southern preflight needs the frozen cohort and checked Nasdaq feed");
  }
  const local = localDate(asOf);
  const today = local.slice(0, 10), now = local.slice(11, 16);
  const source = extractSouthernStatus(snapshot);
  if (source.publishedOn > today) throw new Error("Public source date is after the local date");
  const prior = market.findLast(({ date }) => date < today);
  const priorCloseStatus = checkPriorClose({ date: today, asOf, calendar: checkedMarket, actualDate: prior?.date });
  const priorVerified = priorCloseStatus.status === "available" &&
    !checkedMarket.waitingForConfirmedCloses.some((date) => date < today) && prior &&
    Number.isFinite(prior.adjustedClose) && prior.adjustedClose > 0;
  const sameDayReview = review?.date === today && review?.shareCode === SHARE && review?.channel === "southern-direct-public-model";
  const cutoff = sameDayReview && typeof review.cutoffLocal === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(review.cutoffLocal) &&
    review.cutoffLocal <= "15:00" ? review.cutoffLocal : null;
  const min = sameDayReview && Number.isSafeInteger(review.minOrderCents) && review.minOrderCents > 0 ?
    review.minOrderCents : null;
  const gaps = [];
  if (source.publishedOn !== today) gaps.push("status_snapshot_not_same_day");
  if (source.availability !== "advertised_open") gaps.push("public_status_not_open");
  if (source.publicLimitCents === null) gaps.push("public_limit_not_unambiguous");
  if (!sameDayReview || review.confirmedJointOpen !== true) gaps.push("same_day_joint_calendar_not_confirmed");
  if (!cutoff) gaps.push("direct_cutoff_not_verified");
  if (min === null) gaps.push("direct_minimum_not_verified");
  if (!priorVerified) gaps.push("prior_official_close_not_verified");
  const archivedClosed = confirmedClosures.includes(today);
  const marketClosed = (checkedMarket.closedDates ?? []).includes(today);
  const status = today < protocol.start ? "awaiting_start" :
    archivedClosed || !marketDay(today) || marketClosed ? "closed_or_no_session" :
      now >= (cutoff ?? "15:00") ? "past_cutoff" :
        gaps.length ? "needs_verified_inputs" : "draft_only";
  const entry = status === "draft_only" ? { kind: "open", date: today, shareCode: SHARE, cutoffLocal: cutoff,
    limitCents: source.publicLimitCents, minOrderCents: min, priorCloseDate: prior.date, priorClose: prior.adjustedClose } : null;
  return { status, localDate: today, start: protocol.start, source, gaps, priorCloseStatus, candidateOpenEntry: entry,
    nextArchivedClosure: confirmedClosures.filter((date) => date >= today).sort()[0] ?? null, writesReceipt: false };
}

module.exports = { SOURCE, extractSouthernStatus, readSouthernStatusBytes, assertSouthernOpenQuota, buildSouthernPreflight };
