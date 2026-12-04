const { isDate } = require("./drawdown-vxn-study");
const { scanDrawdown } = require("./top-up-trend-study");

const DAY = 86400000, WAIT = 22;
const LEVELS = ["reminder10", "review15", "review20", "eitherReview"];
const STATE_LEVELS = [10, 15, 20];
const select = (row, level) => level === "eitherReview" ? row.hits.some((n) => n >= 15) : row.hits.includes(Number(level.slice(-2)));
const atDepth = (row, level) => row?.episode && Number.isFinite(row.depth) && row.depth + 1e-8 >= level;

function depthOccupancy(rows, from) {
  return Object.fromEntries(STATE_LEVELS.map((level) => {
    const counts = new Map();
    const eligible = rows.filter(({ observation }) => atDepth(observation, level));
    for (const { observation: { episode } } of eligible) counts.set(episode, (counts.get(episode) ?? 0) + 1);
    const [episode, observations] = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? [];
    return [level, { observationsAtDepth: eligible.length, distinctRounds: counts.size,
      observationsWithoutFreshCrossing: eligible.filter(({ freshHits, observation }) =>
        !freshHits.some((row) => row.episode === observation.episode && row.hits.includes(level))).length,
      observationsFromRoundsStartedEarlier: eligible.filter(({ observation }) => observation.episode < from).length,
      largestRound: episode === undefined ? null : { firstReminderDate: episode, observations, shareOfDepth: observations / eligible.length } }];
  }));
}

function longestQuietStreak(years, level) {
  let first = null, best = null;
  for (const { year, counts } of years) {
    if (counts[level]) { first = null; continue; }
    first ??= year;
    const length = year - first + 1;
    if (!best || length > best.years) best = { from: first, through: year, years: length };
  }
  return best;
}

function summarizeCadence(observations, from, through) {
  const selected = observations.filter(({ date }) => date >= from && date <= through);
  const count = (rows) => Object.fromEntries(LEVELS.map((level) => [level, rows.filter((row) => select(row, level)).length]));
  const fullYears = [];
  for (let y = Number(from.slice(0, 4)); `${y}-12-31` <= through; y++) {
    if (`${y}-01-01` < from) continue;
    fullYears.push({ year: y, counts: count(selected.filter(({ date }) => date.startsWith(String(y)))) });
  }
  const reviews = selected.filter((row) => select(row, "eitherReview"));
  const groups = new Map();
  for (const { episode, hits } of reviews) {
    if (!groups.has(episode)) groups.set(episode, new Set());
    for (const level of hits.filter((n) => n >= 15)) groups.get(episode).add(level);
  }
  const lastYear = through.slice(0, 4);
  return { from, through, counts: count(selected), reviewDates: reviews.length, distinctReviewRounds: groups.size,
    roundsWithBothReviewsInSpan: [...groups.values()].filter((levels) => levels.size === 2).length,
    sameDayBothReviews: reviews.filter(({ hits }) => hits.includes(15) && hits.includes(20)).length,
    completeCalendarYears: fullYears.length, fullYears,
    lastPartialCalendarYear: through.slice(5) === "12-31" ? null :
      { year: Number(lastYear), counts: count(selected.filter(({ date }) => date.startsWith(lastYear))) },
    yearsWithout: Object.fromEntries(LEVELS.map((level) => [level, fullYears.filter(({ counts }) => !counts[level]).length])),
    atDepth: { marketSessions: selected.length, byLevel: depthOccupancy(selected.map((observation) =>
      ({ observation, freshHits: [observation] })), from) },
    longestNoReviewYearStreak: longestQuietStreak(fullYears, "eitherReview"),
    maxCalendarDaysBetweenReviewDates: reviews.length >= 2 ? Math.max(...reviews.slice(1).map(({ date }, i) =>
      (Date.parse(date) - Date.parse(reviews[i].date)) / DAY)) : null };
}

function knownAtOpen(observations, dealingDates) {
  // A signal at a US close can first be used on a later modeled dealing date.
  const byDay = [], knownCloses = [];
  let j = 0;
  for (const day of dealingDates) {
    const dayHits = [];
    while (observations[j]?.date < day) {
      if (observations[j].hits.length && (byDay.length || !(observations[j + 1]?.date < day))) dayHits.push(observations[j]);
      j++;
    }
    byDay.push(dayHits);
    knownCloses.push(observations[j - 1]);
  }
  return { byDay, knownCloses };
}

function fundingOpportunity(observations, dealingDates, from, through) {
  const { byDay, knownCloses } = knownAtOpen(observations, dealingDates);
  return [1, 14, 28].map((payday) => {
    let i = 0, recentOrImmature = 0, months = 0;
    const chances = Object.fromEntries(LEVELS.map((level) => [level, { offsets: [], rounds: new Set() }]));
    const states = [];
    const startMonth = new Date(`${from.slice(0, 7)}-01`);
    for (let month = startMonth; month.toISOString().slice(0, 10) <= through; month.setUTCMonth(month.getUTCMonth() + 1)) {
      const nominal = `${month.toISOString().slice(0, 7)}-${String(payday).padStart(2, "0")}`;
      if (nominal < from || nominal > through) continue;
      while (dealingDates[i] && dealingDates[i] < nominal) i++;
      if (!dealingDates[i + WAIT] || dealingDates[i + WAIT] > through) { recentOrImmature++; continue; }
      months++;
      states.push({ observation: knownCloses[i], freshHits: byDay[i] });
      for (const level of LEVELS) {
        for (let k = i; k < i + WAIT; k++) {
          const hits = byDay[k].filter((row) => select(row, level));
          if (!hits.length) continue;
          chances[level].offsets.push(k - i);
          for (const { episode } of hits) chances[level].rounds.add(episode);
          break;
        }
      }
    }
    return { payday, completeMonths: months, monthsWithoutFullWindow: recentOrImmature,
      depthAtArrival: { monthsWithPriorClose: states.filter(({ observation }) => observation).length,
        byLevel: depthOccupancy(states, from) },
      coverage: Object.fromEntries(Object.entries(chances).map(([level, { offsets, rounds }]) => [level, {
        matchedFundingMonths: offsets.length, distinctFirstOpportunityRounds: rounds.size,
        fractionOfCompleteMonths: months ? offsets.length / months : null,
        cashArrivedOnOpeningWithReview: offsets.filter((n) => n === 0).length }])) };
  });
}

function studyReviewOpportunity({ market, from = "1990-01-01", recentFrom = "2015-01-01", fundDates = [] }) {
  const ordered = (dates) => dates.every((date, i) => isDate(date) && (!i || date > dates[i - 1]));
  if (!market?.length || !ordered(market.map(({ date }) => date)) || !ordered(fundDates) || !isDate(from) ||
      !isDate(recentFrom) || from > recentFrom || recentFrom > market.at(-1).date || market[0].date >= from ||
      market.some(({ adjustedClose }) => !Number.isFinite(adjustedClose) || adjustedClose <= 0)) {
    throw new Error("Use ordered NDX history with earlier peak context and validated modeled dealing dates");
  }
  const observations = scanDrawdown(market, "history");
  const dates = market.map(({ date }) => date), through = dates.at(-1);
  const fund = fundDates.filter((date) => date > dates[0] && date <= through);
  return { scope: "historical_review_frequency_and_funding_overlap_not_returns_or_action", releaseDeadlineOpeningOffset: WAIT,
    cadence: { full: summarizeCadence(observations, from, through), since2015: summarizeCadence(observations, recentFrom, through) },
    funding: { index: fundingOpportunity(observations, dates, from, through),
      indexRecent: fundingOpportunity(observations, dates, recentFrom, through),
      southernNoticeCalendar: fund.length ? { from: fund[0], through: fund.at(-1),
        schedules: fundingOpportunity(observations, fund, fund[0], fund.at(-1)) } : null } };
}

module.exports = { studyReviewOpportunity, summarizeCadence, fundingOpportunity, knownAtOpen };
