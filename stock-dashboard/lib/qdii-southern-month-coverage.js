const { isDate } = require("./drawdown-vxn-study");
const { checkPriorClose } = require("./qdii-prior-close");

const DAY = 86_400_000;

function buildSouthernMonthCoverage({ month, asOf, protocol, calendar, archive }) {
  const first = month + "-01";
  if (typeof month !== "string" || !isDate(first) || protocol?.shareCode !== "021000" || !isDate(protocol.start) ||
      typeof asOf !== "string" || !Number.isFinite(Date.parse(asOf)) || new Date(asOf).toISOString() !== asOf ||
      !isDate(calendar?.calendarVerifiedThrough) || !Array.isArray(calendar.closedDates) || !Array.isArray(archive?.receipts)) {
    throw new Error("Use YYYY-MM, a current UTC clock, a verified calendar and the Southern I source archive");
  }
  const local = new Date(Date.parse(asOf) + 8 * 3_600_000).toISOString();
  const today = local.slice(0, 10), localTime = local.slice(11, 16);
  const closures = new Set(calendar.closedDates);
  const availability = new Map(), navs = new Set();
  for (const { entry } of archive.receipts) {
    if (entry.kind === "nav") navs.add(entry.date);
    else availability.set(entry.date, entry);
  }
  const dates = [];
  for (let time = Date.parse(first); ; time += DAY) {
    const utc = new Date(time), date = utc.toISOString().slice(0, 10);
    if (!date.startsWith(month + "-")) break;
    const weekday = ![0, 6].includes(utc.getUTCDay());
    const nasdaq = !weekday ? "weekend" : date > calendar.calendarVerifiedThrough ? "calendar_unverified" :
      closures.has(date) ? "scheduled_closed" : "scheduled_session";
    const existing = availability.get(date);
    let state;
    if (date < protocol.start) state = "before_start";
    else if (!weekday) state = "weekend";
    else if (existing?.kind === "closed") state = "verified_closed_receipt";
    else if (existing?.kind === "open" && nasdaq === "scheduled_closed") state = "open_receipt_conflicts_with_nasdaq_calendar";
    else if (existing?.kind === "open") state = navs.has(date) ? "verified_open_and_nav_receipts" :
      date < today ? "verified_open_nav_pending" : "verified_open_nav_not_due";
    else if (archive.firstUnarchived) state = "receipt_prefix_unverified";
    else if (date < today || (date === today && localTime >= "15:00")) state = "missing_past_cutoff_receipt";
    else if (date === today) state = "check_same_day_channel";
    else state = "future_channel_unverified";
    const expectsClose = weekday && date >= protocol.start && state !== "verified_closed_receipt" && nasdaq === "scheduled_session";
    dates.push({ date, nasdaq, state, archivedCutoffLocal: existing?.cutoffLocal ?? null,
      expectedPriorUsClose: expectsClose ? checkPriorClose({ date, asOf, calendar }).expectedDate : null });
  }
  const countByState = Object.create(null);
  for (const { state } of dates) countByState[state] = (countByState[state] ?? 0) + 1;
  return { scope: "read_only_coverage_not_scoring_or_channel_authorization", month, asOf, today,
    sourcePrefixComplete: !archive.firstUnarchived, firstUnarchived: archive.firstUnarchived ?? null, countByState,
    firstMissingPastCutoff: dates.find(({ state }) => state === "missing_past_cutoff_receipt")?.date ?? null,
    pendingNavDates: dates.filter(({ state }) => state === "verified_open_nav_pending").map(({ date }) => date),
    nextChannelCheck: dates.find(({ nasdaq, state }) => nasdaq !== "calendar_unverified" &&
      ["check_same_day_channel", "future_channel_unverified"].includes(state))?.date ?? null,
    dates, writesReceipt: false };
}

module.exports = { buildSouthernMonthCoverage };
