const { replaySouthernSharedQueue } = require("./qdii-southern-shared-queue");

const monthAt = (date, offset) => {
  const first = new Date(date.slice(0, 7) + "-01");
  first.setUTCMonth(first.getUTCMonth() + offset);
  return first.toISOString().slice(0, 10);
};
const mean = (list) => list.length ? list.reduce((sum, x) => sum + x, 0) / list.length : null;
const EPS = 1e-8;

function summarize(windows, schedules, policies) {
  const scored = windows.filter(({ fullyMatched }) => fullyMatched);
  return { windowCount: windows.length, matched: scored.length, paydays: Object.fromEntries(schedules.map(({ payday }) =>
    [payday, Object.fromEntries(policies.map((policy) => {
      const values = scored.map((window) => window.paydays[payday][policy]);
      return [policy, { meanEdgePercent: mean(values), worstEdgePercent: values.length ? Math.min(...values) : null,
        positiveWindows: values.filter((value) => value > EPS).length }];
    }))])) };
}

function buildSouthernQueueHorizons({ rows, schedules, from, budgetCents, protocol, policies, settlementSessions,
  months = [12, 24] }) {
  const firstMonth = monthAt(from, from.endsWith("-01") ? 0 : 1);
  const indexed = schedules.map(({ payday, deposits }) => ({ payday,
    months: new Map(deposits.map(({ scheduled, ...row }) => [scheduled.slice(0, 7), row])) }));
  return months.map((length) => {
    const windows = [];
    for (let start = firstMonth; start <= rows.at(-1)?.date; start = monthAt(start, 1)) {
      const throughFunding = monthAt(start, length);
      const funded = indexed.map(({ months }) =>
        Array.from({ length }, (_, i) => months.get(monthAt(start, i).slice(0, 7))));
      if (funded.some((group) => group.some((row) => !row))) continue;
      const lastMonthSession = rows.findLastIndex(({ date }) => date < throughFunding);
      const last = Math.max(lastMonthSession, ...funded.map((group) => group.at(-1).index));
      const markIndex = last + settlementSessions;
      const mark = rows[markIndex]?.date;
      if (!mark) continue;
      const capacity = rows.slice(0, markIndex + 1);
      const outcomes = funded.map((deposits) => replaySouthernSharedQueue({ rows: capacity, deposits, budgetCents, protocol, policies }));
      const fullyMatched = outcomes.every((row) => row.fullyMatched);
      windows.push({ start, throughFundingExclusive: throughFunding, mark, fullyMatched,
        paydays: Object.fromEntries(outcomes.map(({ deposits, policies: results }, i) =>
          [schedules[i].payday, { lastFunding: deposits.at(-1),
            priorDropTriggerDates: funded[i].filter(({ bucket }) => bucket === "drop").map(({ date }) => date),
            ...Object.fromEntries(policies.map((policy) => [policy, fullyMatched ? results[policy].queuedEdgePercent : null])) }])) });
    }
    let previousMark = "";
    const disjoint = windows.filter(({ start, mark }) => {
      if (start <= previousMark) return false;
      previousMark = mark;
      return true;
    });
    return { months: length, rolling: summarize(windows, schedules, policies),
      disjoint: { ...summarize(disjoint, schedules, policies), starts: disjoint.map(({ start }) => start) }, windows };
  });
}

module.exports = { buildSouthernQueueHorizons };
