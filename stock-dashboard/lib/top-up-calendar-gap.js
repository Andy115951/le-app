const { pairedFundCalendars } = require("./top-up-fund-nav-transfer");

const PAYDAYS = Array.from({ length: 28 }, (_, i) => i + 1);
const RULES = ["earliest", "waitAfterAnyGap", "waitAfterUpGap", "waitAfterDownGap"];
const EPS = 1e-9;
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const waits = (rule, event) => Boolean(event && (rule === "waitAfterAnyGap" ||
  (rule === "waitAfterUpGap" && event.direction > 0) || (rule === "waitAfterDownGap" && event.direction < 0)));

function gapEvents(market, calendar, union) {
  const position = new Map(union.map((date, i) => [date, i]));
  let session = -1, previous = -1;
  return calendar.flatMap((date, i) => {
    while (market[session + 1]?.date < date) session++;
    const start = previous;
    previous = session;
    const usCloses = session - start;
    const index = position.get(date);
    if (start < 0 || usCloses < 2 || !calendar[i + 1] || union[index - 1] !== calendar[i - 1]) return [];
    const move = market[session].adjustedClose / market[start].adjustedClose - 1;
    return [{ i, date, next: calendar[i + 1], usCloses, direction: Math.sign(move),
      latestClose: market[session].date }];
  });
}

function scoreEvents(events, rule) {
  const strata = new Map();
  for (const event of events) {
    const key = event.date.slice(0, 4) + ":" + Math.min(3, event.usCloses);
    if (!strata.has(key)) strata.set(key, []);
    strata.get(key).push(event);
  }
  const active = events.filter((event) => waits(rule, event));
  const fundScores = [0, 1].map((fund) => {
    const values = active.map(({ edge }) => edge[fund]);
    const expected = [...strata.values()].reduce((sum, group) => sum +
      mean(group.map(({ edge }) => edge[fund])) * group.filter((event) => waits(rule, event)).length, 0);
    const meanEdge = values.length ? mean(values) : 0;
    return { meanWaitEdgePercent: meanEdge, versusMatchedWaitPercent: values.length ? meanEdge - expected / values.length : 0,
      waitWinCount: values.filter((edge) => edge > EPS).length,
      edgeWithoutBestWaitPercent: values.length > 1 ? (meanEdge * values.length - Math.max(...values)) / (values.length - 1) : null };
  });
  return { waits: active.length, fundScores };
}

function scoreFunding({ calendar, rows, monthStarts, byIndex, rule }) {
  const phases = PAYDAYS.map((day) => {
    const arrivals = monthStarts.map((month) => month + String(day).padStart(2, "0"));
    const indices = [];
    let cursor = 0;
    for (const date of arrivals) {
      while (calendar[cursor] < date) cursor++;
      if (!calendar[cursor + 1] || Date.parse(calendar[cursor]) - Date.parse(date) > 14 * 86_400_000) {
        throw new Error("Every simulated contribution needs the first dealing date and a mature next price");
      }
      if (indices.at(-1) === cursor) throw new Error("Simulated monthly contributions cannot share a modeled arrival");
      indices.push(cursor);
    }
    const delayed = indices.filter((i) => waits(rule, byIndex.get(i)));
    const edgesPercent = rows.map((fund) => {
      // At a common later NAV mark, value divided by that mark is the number of purchased units.
      const earliestUnits = indices.reduce((units, i) => units + 1 / fund[i].nav, 0);
      const difference = delayed.reduce((units, i) => units + 0.5 * (1 / fund[i + 1].nav - 1 / fund[i].nav), 0);
      return 100 * difference / earliestUnits;
    });
    return { day, mark: calendar[indices.at(-1) + 1], waits: delayed.length, edgesPercent };
  });
  const all = phases.flatMap(({ edgesPercent }) => edgesPercent);
  return { months: monthStarts.length, meanPercent: mean(all), worstPercent: Math.min(...all), bestPercent: Math.max(...all),
    positivePaydaysBothFunds: phases.filter(({ edgesPercent }) => edgesPercent.every((edge) => edge > EPS)).length, phases };
}

function auditCalendarGap({ market, reference, other, from, holdoutFrom, throughYear, through }) {
  if (!from.endsWith("-01-01") || !holdoutFrom.endsWith("-01-01") || !(from < holdoutFrom) ||
      !Number.isInteger(throughYear) || throughYear < Number(holdoutFrom.slice(0, 4)) || through <= throughYear + "-12-31") {
    throw new Error("Use disjoint full funding years and a checked tail for final settlement");
  }
  const { calendar, rows, unmatchedDates } = pairedFundCalendars({ reference, other, from, through });
  if (calendar.at(-1) !== through || market[0]?.date >= from || !market.some(({ date }) => date === through)) {
    throw new Error("Need prior market history and a shared scoring endpoint");
  }
  const union = [...new Set([...reference, ...other].map(({ date }) => date))].sort();
  const events = gapEvents(market, calendar, union).map((event) => ({ ...event,
    edge: rows.map((fund) => 50 * (fund[event.i].nav / fund[event.i + 1].nav - 1)) }));
  const byIndex = new Map(events.map((event) => [event.i, event]));
  const train = events.filter(({ next }) => next < holdoutFrom);
  const holdout = events.filter(({ date, next }) => date >= holdoutFrom && next <= throughYear + "-12-31");
  const chosen = ["waitAfterUpGap", "waitAfterDownGap"].reduce((best, rule) => {
    const { fundScores } = scoreEvents(train, rule);
    const score = Math.min(...fundScores.flatMap(({ meanWaitEdgePercent, versusMatchedWaitPercent }) =>
      [meanWaitEdgePercent, versusMatchedWaitPercent]));
    return score > best.score + EPS ? { rule, score } : best;
  }, { rule: "earliest", score: 0 });
  const scorePeriod = (startYear, endYear, sample, mustSettleBefore) => {
    const monthStarts = Array.from({ length: (endYear - startYear + 1) * 12 }, (_, i) =>
      String(startYear + Math.floor(i / 12)) + "-" + String(i % 12 + 1).padStart(2, "0") + "-");
    const rules = Object.fromEntries(RULES.map((rule) => {
      const funding = scoreFunding({ calendar, rows, monthStarts, byIndex, rule });
      if (mustSettleBefore && funding.phases.some(({ mark }) => mark >= mustSettleBefore)) {
        throw new Error("Funding decisions in the earlier period must settle before the held-out period");
      }
      return [rule, { event: scoreEvents(sample, rule), funding }];
    }));
    return { startYear, endYear, uniqueGapEvents: sample.length, rules };
  };
  const holdoutYear = Number(holdoutFrom.slice(0, 4));
  return { scope: "historical_common_rmb_nav_proxy_not_verified_channel_capacity", through, unmatchedDates,
    trainedChoice: chosen, train: scorePeriod(Number(from.slice(0, 4)), holdoutYear - 1, train, holdoutFrom),
    holdout: scorePeriod(holdoutYear, throughYear, holdout, null) };
}

module.exports = { auditCalendarGap, gapEvents, scoreEvents };
