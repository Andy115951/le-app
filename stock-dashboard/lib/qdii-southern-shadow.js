const { isDate } = require("./drawdown-vxn-study");
const { digest } = require("./top-up-forward");
const { evaluateShadowHorizon } = require("./qdii-forward-shadow");

const DAY = 86_400_000;
const SHA = (value) => digest(JSON.stringify(value));
const positive = (v) => Number.isFinite(v) && v > 0;
const cents = (v) => Number.isSafeInteger(v) && v >= 0;
const timestamp = (v) => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const china = (v) => new Date(Date.parse(v) + 8 * 3_600_000).toISOString();
const shift = (v, days) => new Date(Date.parse(v) + days * DAY).toISOString().slice(0, 10);
const weekday = (v) => [1, 2, 3, 4, 5].includes(new Date(v).getUTCDay());

function assertProtocol(protocol) {
  if (protocol?.id !== "qdii-southern-i-forward-shadow-v1" || protocol.shareCode !== "021000" ||
      protocol.channel !== "southern-direct-public-model" || protocol.start !== "2026-12-01" ||
      !timestamp(protocol.frozenAt) || china(protocol.frozenAt).slice(0, 10) >= protocol.start ||
      protocol.horizons?.join(",") !== "12,36,60,120" || protocol.primaryMonths !== 60 ||
      protocol.budgetCents !== 4000 || protocol.ordinaryCents !== 16000 || protocol.purchaseFeeBps !== 0 ||
      protocol.waitSessions !== 22 || protocol.reservePercent !== 50 || protocol.dipPercent !== 3 ||
      protocol.minRelativeEdgePercent !== 0.5) throw new Error("Invalid frozen Southern I protocol");
}

function normalize(entry, recordedAt, protocol) {
  const { kind, date, shareCode } = entry ?? {};
  if (shareCode !== protocol.shareCode || !isDate(date) || date < protocol.start || !weekday(date)) {
    throw new Error("Use the frozen Southern share class and a weekday on or after the start");
  }
  const local = china(recordedAt), today = local.slice(0, 10), now = local.slice(11, 16);
  const base = { kind, date, shareCode };
  if (kind === "closed") {
    if (date < today || date > shift(today, 90) || (date === today && now >= "15:00")) {
      throw new Error("Record a confirmed closure in advance or by 15:00 Shanghai on that day");
    }
    return base;
  }
  if (kind === "open") {
    const { cutoffLocal, limitCents, minOrderCents, priorCloseDate, priorClose } = entry;
    if (date !== today || typeof cutoffLocal !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(cutoffLocal) ||
        cutoffLocal > "15:00" || now >= cutoffLocal || !cents(limitCents) || !cents(minOrderCents) || !minOrderCents ||
        !isDate(priorCloseDate) || priorCloseDate >= date || !positive(priorClose)) {
      throw new Error("Require a same-day pre-cutoff public gross limit, positive order minimum, and prior index close");
    }
    return { ...base, cutoffLocal, limitCents, minOrderCents, priorCloseDate, priorClose };
  }
  if (kind === "nav") {
    if (date >= today || !positive(entry.reinvestedNav)) throw new Error("Use a published NAV from a completed China date");
    return { ...base, reinvestedNav: entry.reinvestedNav };
  }
  throw new Error("Unknown Southern evidence kind");
}

function indexEvidence(protocol, receipts, asOf) {
  assertProtocol(protocol);
  if (!timestamp(asOf) || asOf < protocol.frozenAt || !Array.isArray(receipts)) throw new Error("Invalid Southern capture time or ledger");
  let previous = null, last = protocol.frozenAt;
  const protocolSha256 = SHA(protocol), states = new Map(), navs = new Map();
  for (const receipt of receipts) {
    const { recordedAt } = receipt ?? {};
    if (!timestamp(recordedAt) || recordedAt < last || recordedAt > asOf) throw new Error("Invalid Southern receipt order");
    const entry = normalize(receipt.entry, recordedAt, protocol);
    if (receipt.hash !== SHA({ protocolSha256, previous, recordedAt, entry }) ||
        JSON.stringify(entry) !== JSON.stringify(receipt.entry)) throw new Error("Southern receipt chain does not match");
    if (entry.kind === "nav") {
      if (states.get(entry.date)?.kind !== "open" || navs.has(entry.date)) throw new Error("NAV requires one earlier open receipt");
      navs.set(entry.date, entry.reinvestedNav);
    } else {
      if (states.has(entry.date)) throw new Error("An availability receipt already exists for that date");
      states.set(entry.date, entry);
    }
    previous = receipt.hash;
    last = recordedAt;
  }
  return { states, navs, previous, protocolSha256 };
}

function makeReceipt({ protocol, receipts, entry, recordedAt }) {
  const { previous, protocolSha256 } = indexEvidence(protocol, receipts, recordedAt);
  const input = normalize(entry, recordedAt, protocol);
  const receipt = { recordedAt, entry: input, hash: SHA({ protocolSha256, previous, recordedAt, entry: input }) };
  indexEvidence(protocol, [...receipts, receipt], recordedAt);
  return receipt;
}

function buildSouthernShadow({ protocol, receipts, asOf, market, marketCalendarThrough, missingMarketCloses = [] }) {
  const { states, navs, previous, protocolSha256 } = indexEvidence(protocol, receipts, asOf);
  if (!isDate(marketCalendarThrough) || !Array.isArray(market) || !Array.isArray(missingMarketCloses)) {
    throw new Error("A verified market series and calendar are required");
  }
  const today = china(asOf).slice(0, 10);
  const days = [];
  let index = -1, priorMonth = "", ordinaryPending = 0, ordinaryInvestedCents = 0, fundedMonths = 0;
  let firstMissing = null;
  for (let date = protocol.start; date < today; date = shift(date, 1)) {
    if (!weekday(date)) continue;
    const row = states.get(date);
    if (!row) { firstMissing = { date, reason: "missing_pre_cutoff_evidence" }; break; }
    if (row.kind === "closed") continue;
    while (market[index + 1]?.date < date) index++;
    if (date > marketCalendarThrough || missingMarketCloses.some((v) => v < date) ||
        market[index]?.date !== row.priorCloseDate || market[index]?.adjustedClose !== row.priorClose) {
      firstMissing = { date, reason: "prior_official_close_unverified" }; break;
    }
    if (!navs.has(date)) { firstMissing = { date, reason: "awaiting_published_nav" }; break; }
    const month = date.slice(0, 7);
    const deposit = priorMonth !== month;
    priorMonth = month;
    if (deposit) { ordinaryPending += protocol.ordinaryCents; fundedMonths++; }
    const candidate = Math.min(ordinaryPending, row.limitCents);
    const ordinary = candidate >= row.minOrderCents ? candidate : 0;
    ordinaryPending -= ordinary;
    ordinaryInvestedCents += ordinary;
    days.push({ ...row, index: days.length, deposit, nav: navs.get(date), netCapacityCents: row.limitCents - ordinary });
  }
  return { protocolId: protocol.id, protocolSha256, lastReceiptSha256: previous, through: days.at(-1)?.date ?? null,
    validationDealingDays: days.length, firstMissing,
    status: today < protocol.start ? "awaiting_start" : firstMissing ? "incomplete_evidence" :
      days.length ? "recorded" : "awaiting_verified_dealing_days",
    ordinaryDcaModel: { fundedMonths, fundedCents: fundedMonths * protocol.ordinaryCents,
      investedCents: ordinaryInvestedCents, queuedCents: ordinaryPending },
    horizons: protocol.horizons.map((months) => evaluateShadowHorizon(days, protocol, months)), shadowOnly: true };
}

module.exports = { makeReceipt, indexEvidence, buildSouthernShadow };
