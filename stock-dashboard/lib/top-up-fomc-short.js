const { isDate } = require("./drawdown-vxn-study");
const { fundingDates } = require("./top-up-short-wait");
const { replaySingleRelease } = require("./qdii-southern-entry-attribution");
const { fundedPlan } = require("./top-up-normalized-drop");
const { releaseMatrix } = require("./top-up-normalized-one-day-ceiling");

const PAYDAYS = [1, 7, 14, 21, 28];
const mean = (values) => values.length ? values.reduce((sum, x) => sum + x, 0) / values.length : null;

function announcedDates({ years }, from, through) {
  if (!Array.isArray(years) || !isDate(from) || !isDate(through) || from > through) throw new Error("Need a bounded FOMC calendar");
  const all = new Map();
  for (const { year, announced, source, days } of years) {
    if (!Number.isInteger(year) || all.has(year) || !isDate(announced) || announced >= `${year}-01-01` ||
        !/^https:\/\/www\.federalreserve\.gov\/newsevents\/pressreleases\/monetary\d{8}[a-z]\.htm$/.test(source) ||
        !Array.isArray(days) || days.length !== 8 || days.some((day, i) => !/^\d\d-\d\d$/.test(day) ||
          !isDate(`${year}-${day}`) || (i && day <= days[i - 1]))) throw new Error("Use distinct annual FOMC schedules published before their year");
    all.set(year, days.map((day) => `${year}-${day}`));
  }
  const dates = new Set();
  for (let y = Number(from.slice(0, 4)); y <= Number(through.slice(0, 4)); y++) {
    if (!all.has(y)) throw new Error("No originally announced meeting schedule for " + y);
    for (const date of all.get(y)) if (date >= from && date <= through) dates.add(date);
  }
  return dates;
}

function scoreFomcBlock(rows, events, protocol) {
  if (protocol?.waitSessions !== 22 || protocol.reservePercent !== 50) throw new Error("Keep the half-lot wait and day-22 mark");
  const priced = rows.flatMap((row, index) => {
    const mark = rows[index + protocol.waitSessions]?.date;
    if (!mark) return [];
    const plan = rows.slice(index, index + protocol.waitSessions + 1);
    const early = replaySingleRelease(plan, 0, protocol), wait = replaySingleRelease(plan, 1, protocol);
    return [{ date: row.date, index, end: index + protocol.waitSessions,
      edge: early.investedCents === protocol.budgetCents && wait.investedCents === protocol.budgetCents
        ? (wait.valueCents / early.valueCents - 1) * 100 : null }];
  });
  const index = new Map(priced.map((row) => [row.index, row]));
  const eligible = priced.filter(({ edge }) => edge !== null);
  const sample = eligible.filter(({ date }) => events.has(date));
  const other = eligible.filter(({ date }) => !events.has(date));
  const weekday = (date) => new Date(date).getUTCDay();
  const placeboPairs = sample.flatMap(({ date, edge }) => {
    const matches = other.filter((row) => row.date.slice(0, 7) === date.slice(0, 7) && weekday(row.date) === weekday(date));
    if (!matches.length) return [];
    const distance = (row) => Math.abs(Date.parse(row.date) - Date.parse(date));
    const placebo = matches.reduce((best, row) => distance(row) < distance(best) ? row : best);
    return [edge - placebo.edge];
  });
  const paydays = Object.fromEntries(PAYDAYS.map((day) => {
    const lots = fundingDates(rows, day).flatMap((row) => index.has(row.index) ? [index.get(row.index)] : []);
    if (!lots.length) return [day, null];
    const active = lots.map(({ date }) => Number(events.has(date)));
    const m = releaseMatrix(fundedPlan(rows, lots), active, protocol, 1);
    if (m.failure) return [day, m.failure];
    return [day, { lots: lots.length, principalCents: m.principalCents, mark: m.mark, event: m.score(active),
      fixed: m.score(active.map(() => 1)) }];
  }));
  return { scheduledDates: events.size, eligibleEventDates: sample.length, unavailableEventDates: events.size - sample.length,
    eventMeanEdgePercent: mean(sample.map(({ edge }) => edge)), otherMeanEdgePercent: mean(other.map(({ edge }) => edge)),
    placeboPairs: placeboPairs.length, meanVsMatchedWeekdayPoints: mean(placeboPairs), paydays };
}

module.exports = { announcedDates, scoreFomcBlock };
