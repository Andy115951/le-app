const { isDate } = require("./drawdown-vxn-study");
const { completedCloseThrough } = require("./top-up-forward");
const feed = require("../research-protocols/top-up-forward-v1.json");
const extension = require("../research-protocols/nasdaq-calendar-extension-2027.json");

const FRED_SOURCE = "https://fred.stlouisfed.org/series/NASDAQ100";
const DAY = 86400000;

function priorCloseCalendar(added = extension) {
  if (!isDate(added?.verifiedThrough) || added.verifiedThrough <= feed.calendar.verifiedThrough ||
      !Array.isArray(added.closedDates) || new Set(added.closedDates).size !== added.closedDates.length ||
      added.closedDates.some((date) => !isDate(date) || date <= feed.calendar.verifiedThrough ||
        date > added.verifiedThrough || [0, 6].includes(new Date(date).getUTCDay()))) {
    throw new Error("Use a bounded Nasdaq calendar extension for prior-close verification");
  }
  return { calendarVerifiedThrough: added.verifiedThrough, closedDates: [...feed.calendar.closedDates, ...added.closedDates] };
}

const defaultPriorCloseCalendar = priorCloseCalendar();

function checkPriorClose({ date, asOf, calendar, actualDate }) {
  if (!isDate(date) || !isDate(calendar?.calendarVerifiedThrough) || date > calendar.calendarVerifiedThrough) {
    return { status: "calendar_unverified", expectedDate: null };
  }
  const closed = new Set(calendar.closedDates ?? []);
  let expectedDate;
  for (let time = Date.parse(date) - DAY; ; time -= DAY) {
    const day = new Date(time);
    const candidate = day.toISOString().slice(0, 10);
    if (![0, 6].includes(day.getUTCDay()) && !closed.has(candidate)) {
      expectedDate = candidate;
      break;
    }
  }
  const status = expectedDate > completedCloseThrough(asOf) ? "awaiting_prior_us_close" :
    actualDate !== expectedDate ? "prior_close_not_available" : "available";
  return { status, expectedDate };
}

module.exports = { FRED_SOURCE, priorCloseCalendar, defaultPriorCloseCalendar, checkPriorClose };
