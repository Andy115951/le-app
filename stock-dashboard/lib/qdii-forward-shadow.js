const { isDate } = require("./drawdown-vxn-study");
const { digest } = require("./top-up-forward");

const DAY_MS = 86_400_000;
const ARM = ["earliest", "fixedSplit22", "localDip3"];
const hash = (v) => digest(JSON.stringify(v));
const cents = (v) => Number.isSafeInteger(v) && v >= 0;
const price = (v) => Number.isFinite(v) && v > 0;
const instant = (v) => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const dayAt = (s) => new Date(Date.parse(s) + 8 * 3_600_000).toISOString().slice(0, 10);
const timeAt = (s) => new Date(Date.parse(s) + 8 * 3_600_000).toISOString().slice(11, 16);
const shift = (date, days) => new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
const weekday = (date) => [1, 2, 3, 4, 5].includes(new Date(date).getUTCDay());

function protocolCheck(p) {
  if (p?.id !== "qdii-nasdaq100-forward-shadow-v1" || p.shareCode !== "160213" || !instant(p.frozenAt) ||
      p.start !== "2026-12-01" || dayAt(p.frozenAt) >= p.start || p.horizons?.join(",") !== "12,36,60,120" ||
      p.budgetCents !== 4000 || p.purchaseFeeBps !== 12 || p.waitSessions !== 22 ||
      p.reservePercent !== 50 || p.dipPercent !== 3 || p.primaryMonths !== 60 || p.minRelativeEdgePercent !== 0.5) {
    throw new Error("Invalid frozen QDII shadow protocol");
  }
}

function normalizeEntry(entry, recordedAt, protocol) {
  const { kind, date } = entry ?? {};
  const today = dayAt(recordedAt);
  if (entry?.shareCode !== protocol.shareCode) throw new Error("Evidence must identify the frozen share class");
  if (!isDate(date) || date < protocol.start || !weekday(date)) throw new Error("Use a weekday on or after the frozen start");
  if (kind === "closed") {
    if (date < today || date > shift(today, 90) || (date === today && timeAt(recordedAt) >= "15:00")) {
      throw new Error("Record a confirmed closure in advance or by 15:00 Shanghai on that day");
    }
    return { kind, date, shareCode: protocol.shareCode };
  }
  if (kind === "open") {
    const { cutoffLocal, netCapacityCents, minOrderCents, priorCloseDate, priorClose } = entry;
    if (typeof cutoffLocal !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(cutoffLocal) || date !== today ||
        cutoffLocal > "15:00" || timeAt(recordedAt) >= cutoffLocal || !cents(netCapacityCents) || !cents(minOrderCents) || !minOrderCents ||
        !isDate(priorCloseDate) || priorCloseDate >= date || !price(priorClose)) {
      throw new Error("Open evidence needs a same-day pre-cutoff receipt, known capacity and an observed prior index close");
    }
    return { kind, date, shareCode: protocol.shareCode, cutoffLocal, netCapacityCents, minOrderCents, priorCloseDate, priorClose };
  }
  if (kind === "nav") {
    if (date >= today || !price(entry.reinvestedNav)) throw new Error("Only published NAV for a completed China date can be recorded");
    return { kind, date, shareCode: protocol.shareCode, reinvestedNav: entry.reinvestedNav };
  }
  throw new Error("Unknown evidence kind (expected open, closed, or nav)");
}

function indexEvidence(protocol, receipts, asOf) {
  protocolCheck(protocol);
  if (!instant(asOf) || asOf < protocol.frozenAt || !Array.isArray(receipts)) throw new Error("Invalid capture time or ledger");
  const states = new Map(), navs = new Map();
  let previous = null, lastAt = protocol.frozenAt;
  for (const receipt of receipts) {
    if (!instant(receipt?.recordedAt) || receipt.recordedAt < lastAt || receipt.recordedAt > asOf) throw new Error("Invalid receipt order");
    const entry = normalizeEntry(receipt.entry, receipt.recordedAt, protocol);
    const payload = { protocolSha256: hash(protocol), previous, recordedAt: receipt.recordedAt, entry };
    if (receipt.hash !== hash(payload) || JSON.stringify(receipt.entry) !== JSON.stringify(entry)) {
      throw new Error("QDII receipt hash chain does not match");
    }
    if (entry.kind === "nav") {
      if (states.get(entry.date)?.kind !== "open" || navs.has(entry.date)) throw new Error("NAV requires one earlier open receipt");
      navs.set(entry.date, entry.reinvestedNav);
    } else {
      if (states.has(entry.date)) throw new Error("An availability receipt already exists for that day");
      states.set(entry.date, entry);
    }
    previous = receipt.hash;
    lastAt = receipt.recordedAt;
  }
  return { states, navs, previous, lastAt };
}

function makeReceipt({ protocol, receipts, entry, recordedAt }) {
  const { previous } = indexEvidence(protocol, receipts, recordedAt);
  const normalized = normalizeEntry(entry, recordedAt, protocol);
  const receipt = { recordedAt, entry: normalized, hash: hash({ protocolSha256: hash(protocol), previous, recordedAt, entry: normalized }) };
  indexEvidence(protocol, [...receipts, receipt], recordedAt);
  return receipt;
}

function evaluateShadowHorizon(days, protocol, months) {
  const deposits = days.filter((day) => day.deposit);
  if (!deposits.length) return { months, status: "awaiting_verified_dealing_days", fundedMonths: 0 };
  const fundedMonths = Math.min(months, deposits.length);
  const deadline = (deposits[months - 1]?.index ?? Infinity) + protocol.waitSessions;
  const pricedDays = days.slice(0, Math.min(deadline + 1, days.length));
  const outcomes = Object.fromEntries(ARM.map((key) => {
    let units = 0, available = 0, invested = 0, gross = 0, openedMonths = 0;
    let holds = [];
    for (const day of pricedDays) {
      if (day.deposit && openedMonths < months) {
        openedMonths++;
        gross += protocol.budgetCents;
        const hold = key === "earliest" ? 0 : Math.floor(protocol.budgetCents * protocol.reservePercent / 100);
        available += protocol.budgetCents - hold;
        if (hold) holds.push({ first: day.index, due: day.index + protocol.waitSessions, anchor: day.priorClose, hold });
      }
      holds = holds.filter((row) => {
        const hit = key === "localDip3" && day.index > row.first && day.priorClose <= row.anchor * (1 - protocol.dipPercent / 100);
        if (hit || day.index >= row.due) { available += row.hold; return false; }
        return true;
      });
      const amount = Math.min(available, day.netCapacityCents);
      if (amount < day.minOrderCents) continue;
      available -= amount;
      invested += amount;
      units += amount / (1 + protocol.purchaseFeeBps / 10_000) / day.nav;
    }
    const value = units * pricedDays.at(-1).nav + gross - invested;
    return [key, { principalCents: gross, investedCents: invested, unspentCashCents: gross - invested, valueCents: value }];
  }));
  const mature = days.length > deadline;
  const edge = (outcomes.localDip3.valueCents / outcomes.earliest.valueCents - 1) * 100;
  const clears = mature && months === protocol.primaryMonths && edge >= protocol.minRelativeEdgePercent &&
    outcomes.localDip3.valueCents > outcomes.fixedSplit22.valueCents;
  return { months, fundedMonths, status: mature ? "mature" : "provisional", markDate: pricedDays.at(-1).date,
    localDipEdgeVsEarliestPercent: edge,
    review: clears ? "candidate_for_independent_validation" : "no_adoption", outcomes };
}

function buildQdiiForwardShadow({ protocol, receipts, asOf, market, marketCalendarThrough, missingMarketCloses = [] }) {
  const { states, navs, previous } = indexEvidence(protocol, receipts, asOf);
  if (!isDate(marketCalendarThrough) || !Array.isArray(market) || !Array.isArray(missingMarketCloses)) {
    throw new Error("A checked market series and calendar boundary are required");
  }
  const prior = market.filter(({ date }) => date < protocol.start);
  let i = prior.length - 1, month = "";
  let missing = null;
  const days = [];
  const through = shift(dayAt(asOf), -1);
  for (let date = protocol.start; date <= through; date = shift(date, 1)) {
    if (!weekday(date)) continue;
    const observation = states.get(date);
    if (!observation) { missing = { date, reason: "missing_pre_cutoff_evidence" }; break; }
    if (observation.kind === "closed") continue;
    while (market[i + 1]?.date < date) i++;
    if (date > marketCalendarThrough || missingMarketCloses.some((missingDate) => missingDate < date) ||
        !market[i] || market[i].date !== observation.priorCloseDate || market[i].adjustedClose !== observation.priorClose) {
      missing = { date, reason: "prior_official_close_unverified" }; break;
    }
    if (!navs.has(date)) { missing = { date, reason: "awaiting_published_nav" }; break; }
    const deposit = month !== date.slice(0, 7);
    month = date.slice(0, 7);
    days.push({ ...observation, index: days.length, nav: navs.get(date), deposit });
  }
  return { protocolId: protocol.id, protocolSha256: hash(protocol), lastReceiptSha256: previous,
    through: days.at(-1)?.date ?? null, validationDealingDays: days.length, firstMissing: missing,
    status: dayAt(asOf) < protocol.start ? "awaiting_start" : missing ? "incomplete_evidence" : days.length ? "recorded" : "awaiting_verified_dealing_days",
    horizons: protocol.horizons.map((months) => evaluateShadowHorizon(days, protocol, months)), shadowOnly: true };
}

module.exports = { makeReceipt, indexEvidence, buildQdiiForwardShadow, evaluateShadowHorizon };
