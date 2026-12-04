const { createHash } = require("node:crypto");
const { isDate, validateDrawdownVxnInput } = require("./drawdown-vxn-study");
const { normalizeOpen, simulateExtraAllocation } = require("./extra-allocation-study");

const DAY = 86_400_000;
const POLICIES = ["arrival", "calendarReserve", "review15And20", "review10To20", "monthly10"];
const timestamp = (s) => typeof s === "string" && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
const shift = (date, days) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
const weekday = (date) => [1, 2, 3, 4, 5].includes(new Date(date).getUTCDay());
const digest = (value) => createHash("sha256").update(value).digest("hex");
const canonicalHash = (value) => digest(JSON.stringify(value));
const seriesHash = (rows) => canonicalHash(rows.map(({ date, adjustedClose }) => [date, adjustedClose]));

function parseFredNdxCsv(input) {
  const [header, ...lines] = input.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  if (!/^(observation_date|DATE),NASDAQ100$/.test(header)) throw new Error("Expected a FRED NASDAQ100 CSV");
  const sessions = [];
  let previous = "";
  for (const line of lines) {
    const cells = line.split(",");
    const [date, value] = cells;
    if (cells.length !== 2 || !isDate(date) || date <= previous) throw new Error("FRED dates must be valid and ascending");
    previous = date;
    if (value === "" || value === ".") continue;
    const adjustedClose = Number(value);
    if (!Number.isFinite(adjustedClose) || adjustedClose <= 0) throw new Error("Invalid positive FRED index close");
    sessions.push({ date, adjustedClose });
  }
  return sessions;
}

function completedCloseThrough(asOf) {
  const formatter = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", hourCycle: "h23" });
  const { year, month, day, hour } = Object.fromEntries(formatter.formatToParts(new Date(asOf)).map(({ type, value }) => [type, value]));
  const date = `${year}-${month}-${day}`;
  // Always wait until the ordinary close, including on half days.
  return Number(hour) >= 16 ? date : shift(date, -1);
}

function makeCalendar(protocol, extension) {
  const { closedDates, verifiedThrough } = protocol.calendar;
  const seen = new Set(closedDates);
  if (!extension) return { closed: seen, verifiedThrough };
  if (!isDate(extension.verifiedThrough) || extension.verifiedThrough <= verifiedThrough || !Array.isArray(extension.closedDates) ||
      new Set(extension.closedDates).size !== extension.closedDates.length ||
      extension.closedDates.some((date) => !isDate(date) || date <= verifiedThrough || date > extension.verifiedThrough || !weekday(date))) {
    throw new Error("Calendar extension must add unique future weekday closures after the frozen coverage");
  }
  return { closed: new Set([...seen, ...extension.closedDates]), verifiedThrough: extension.verifiedThrough };
}

function expectedSessionsAfter(anchor, through, closed) {
  const dates = [];
  for (let date = shift(anchor, 1); date <= through; date = shift(date, 1)) {
    if (weekday(date) && !closed.has(date)) dates.push(date);
  }
  return dates;
}

function evaluateHorizon(days, nav, months, settings, gate) {
  const deposits = days.filter((day) => day.deposit);
  const last = deposits[months - 1];
  const reserveThrough = last ? last.i + settings.waitSessions : Infinity;
  const ready = Boolean(last && days.at(-1).i >= reserveThrough);
  const active = days.filter((day) => day.i <= reserveThrough);
  if (!active.length) return { months, status: "awaiting_start", fundedMonths: 0 };
  const firstExtraAfterTarget = deposits[months];
  if (firstExtraAfterTarget) {
    for (let i = 0; i < active.length; i++) {
      if (active[i].i >= firstExtraAfterTarget.i) active[i] = { ...active[i], deposit: false };
    }
  }
  const end = active.at(-1);
  const valuation = { rows: nav, endIndex: end.navIndex };
  const outcomes = Object.fromEntries(POLICIES.map((key) => [key, simulateExtraAllocation(key, active, valuation, settings)]));
  const reference = outcomes.arrival;
  return {
    months, status: ready ? "mature" : "provisional", asOfMark: end.date, fundedMonths: Math.min(months, deposits.length),
    policies: Object.fromEntries(Object.entries(outcomes).map(([key, row]) => {
      const endValueDeltaPercent = (row.endingValueCents / reference.endingValueCents - 1) * 100;
      const drawdownDeltaPoints = row.maxDrawdownPercent - reference.maxDrawdownPercent;
      const meetsScreen = ready && months === gate.primaryMonths && key !== "arrival" &&
        endValueDeltaPercent >= gate.minEndValueEdgePercent;
      return [key, { ...row, endValueDeltaPercent, drawdownDeltaPoints,
        review: meetsScreen ? "candidate_for_independent_validation" : "no_adoption" }];
    }))
  };
}

function auditCaptures(journal, expectedProtocolHash, market, capturedAt) {
  if (!journal) return [];
  if (journal.version !== 1 || journal.protocolSha256 !== expectedProtocolHash || !Array.isArray(journal.captures) ||
      !journal.captures.length) throw new Error("Journal belongs to a different protocol or is invalid");
  let last;
  for (const record of journal.captures) {
    const { hash, ...value } = record;
    if (hash !== canonicalHash(value) || value.previous !== (last?.hash ?? null) || !timestamp(value.capturedAt) ||
        value.capturedAt > capturedAt || (last && (value.capturedAt <= last.capturedAt || value.through <= last.through))) {
      throw new Error("Journal capture chain is invalid");
    }
    const prefix = market.filter((row) => row.date <= value.through);
    if (prefix.at(-1)?.date !== value.through || prefix.length !== value.sessions || seriesHash(prefix) !== value.marketSha256) {
      throw new Error("Previously captured index closes have been changed, removed or backfilled");
    }
    last = record;
  }
  return journal.captures;
}

function buildTopUpForward({ protocol, market, capturedAt, calendarExtension, journal }) {
  if (protocol?.version !== 1 || !timestamp(protocol.frozenAt) || !timestamp(capturedAt) || capturedAt < protocol.frozenAt ||
      !isDate(protocol.anchor?.through) || !isDate(protocol.start) || protocol.start.slice(8) !== "01" ||
      protocol.anchor.through > completedCloseThrough(protocol.frozenAt) || protocol.start <= protocol.frozenAt.slice(0, 10) ||
      protocol.horizons?.join(",") !== "12,36,60,120" || protocol.gate?.primaryMonths !== 60 ||
      !Number.isFinite(protocol.gate.minEndValueEdgePercent) || protocol.gate.minEndValueEdgePercent <= 0 ||
      !isDate(protocol.calendar?.verifiedThrough) || protocol.calendar.verifiedThrough < protocol.start ||
      !Array.isArray(protocol.calendar.closedDates) || !protocol.settings) {
    throw new Error("Invalid frozen protocol or capture time");
  }
  validateDrawdownVxnInput({ sessions: market, evaluationStart: protocol.anchor.through,
    evaluationEnd: protocol.start, drawdownPercent: 10 });
  const anchor = market.filter((row) => row.date <= protocol.anchor.through);
  if (anchor.length < 252 || anchor.length !== protocol.anchor.sessions || anchor.at(-1).date !== protocol.anchor.through ||
      seriesHash(anchor) !== protocol.anchor.marketSha256) throw new Error("FRED history no longer matches the frozen anchor");
  const { closed, verifiedThrough } = makeCalendar(protocol, calendarExtension);
  const closeThrough = completedCloseThrough(capturedAt);
  const through = verifiedThrough < closeThrough ? verifiedThrough : closeThrough;
  const expected = expectedSessionsAfter(protocol.anchor.through, through, closed);
  const newMarket = market.slice(anchor.length);
  if (newMarket.some((row, i) => row.date !== expected[i])) {
    throw new Error("No gaps or unverified sessions are allowed after the anchor; check the provider and market calendar");
  }
  const protocolSha256 = canonicalHash(protocol);
  const priorCaptures = auditCaptures(journal, protocolSha256, market, capturedAt);
  const last = priorCaptures.at(-1);
  const latest = market.at(-1).date;
  let captures = priorCaptures;
  if (!last || latest > last.through) {
    if (last && capturedAt <= last.capturedAt) throw new Error("A new capture must have a later capture time");
    const value = { capturedAt, through: latest, sessions: market.length, marketSha256: seriesHash(market), previous: last?.hash ?? null };
    captures = [...captures, { ...value, hash: canonicalHash(value) }];
  }
  const nav = market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  const open = normalizeOpen(market, nav, { calendarMode: "jointNavProxy", capMode: "unlimited" }, "history")
    .filter((row) => row.date >= protocol.start);
  const funded = new Set(open.filter((row) => row.deposit).map((row) => row.date.slice(0, 7)));
  for (let date = protocol.start; date.slice(0, 7) < latest.slice(0, 7);) {
    if (!funded.has(date.slice(0, 7))) throw new Error("A completed funding month has no verified session");
    const next = new Date(date);
    next.setUTCMonth(next.getUTCMonth() + 1);
    date = next.toISOString().slice(0, 10);
  }
  const horizons = protocol.horizons.map((months) => evaluateHorizon(open, nav, months, protocol.settings, protocol.gate));
  return { journal: { version: 1, protocolSha256, captures }, report: {
    protocolId: protocol.id, protocolSha256, start: protocol.start, capturedAt, through: latest,
    calendarVerifiedThrough: verifiedThrough, calendarNeedsExtension: closeThrough > verifiedThrough,
    waitingForConfirmedCloses: expected.slice(newMarket.length), validationSessions: open.length,
    primaryMonths: protocol.gate.primaryMonths, horizons,
    primaryTestMature: horizons.find((row) => row.months === protocol.gate.primaryMonths).status === "mature"
  } };
}

module.exports = { buildTopUpForward, parseFredNdxCsv, seriesHash, completedCloseThrough, digest };
