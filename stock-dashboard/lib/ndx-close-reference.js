const { isDate } = require("./drawdown-vxn-study");
const { defaultPriorCloseCalendar } = require("./qdii-prior-close");
const historical = require("../research-protocols/southern-i-announced-terms-2026.json");
const extension = require("../research-protocols/nasdaq-calendar-extension-2027.json");

const COVERAGE_START = historical.from;
const HOUR = 3600000, DAY = 24 * HOUR;
const calendar = defaultPriorCloseCalendar;
const closedDates = new Set([...historical.nasdaqCalendar.closedDates, ...calendar.closedDates]);
// https://www.nasdaqtrader.com/trader.aspx?id=calendar
const earlyCloseDates = new Set(["2026-11-27", "2026-12-24", ...extension.earlyCloseDates]);
const stamp = (ms) => new Date(ms).toISOString().slice(0, 10);
const isSession = (ms) => ![0, 6].includes(new Date(ms).getUTCDay()) && !closedDates.has(stamp(ms));
const nyHour = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" });

function closeInstant(date) {
  const probe = Date.parse(date + "T20:00:00Z");
  const closeHour = earlyCloseDates.has(date) ? 13 : 16;
  return probe + (closeHour - Number(nyHour.format(probe))) * HOUR;
}

function buildNdxCloseReference(prices, asOf = new Date()) {
  const limit = Date.parse(calendar.calendarVerifiedThrough);
  const start = Date.parse(COVERAGE_START);
  const end = limit + DAY;
  const now = asOf.getTime();
  if (!Number.isFinite(now) || now < start || now >= end) return { status: "calendar_unverified", expectedDate: null, validUntil: null };
  // Regular and early New York closes both occur on the same UTC date.
  const today = stamp(now);
  let last = Date.parse(today) - (now < closeInstant(today) ? DAY : 0);
  while (last >= start && !isSession(last)) last -= DAY;
  if (last < start) return { status: "calendar_unverified", expectedDate: null, validUntil: null };
  const expectedDate = stamp(last);
  const closes = new Set();
  let latest = null;
  for (const row of prices) {
    if (!isDate(row?.market_date) || !["number", "string"].includes(typeof row.close) ||
        !Number.isFinite(Number(row.close)) || Number(row.close) <= 0) continue;
    closes.add(row.market_date);
    if (latest === null || row.market_date > latest) latest = row.market_date;
  }
  if (latest !== expectedDate) return { status: "latest_close_unconfirmed", expectedDate, validUntil: null };
  for (let day = start; day <= last; day += DAY) {
    const issueDate = stamp(day);
    const expected = isSession(day), stored = closes.has(issueDate);
    if (expected !== stored) return { status: "close_history_unconfirmed", expectedDate, validUntil: null, issueDate,
      issue: expected ? "missing_session" : "unexpected_session" };
  }

  let next = last + DAY;
  while (next <= limit && !isSession(next)) next += DAY;
  // Expire at the next scheduled close or before leaving the reviewed calendar.
  const validUntil = next <= limit ? closeInstant(stamp(next)) : end;
  return { status: "current", expectedDate, validUntil: new Date(validUntil).toISOString() };
}

module.exports = { buildNdxCloseReference };
