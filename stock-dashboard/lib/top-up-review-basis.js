const { alignMarketCalendar, omitKnownMismatches } = require("./top-up-return-basis");
const { replayReviewEntries } = require("./top-up-review-entry");
const { prepareSouthernDealing, reserveModeledDca } = require("./qdii-southern-minimum-study");
const { configureCapacity, continuousReplayRows } = require("./qdii-southern-terms-replay");
const { attachShortWaitSignals } = require("./top-up-short-wait");

const FROM_YEAR = 2000;
const EPS = 1e-8;
const mean = (xs) => xs.length ? xs.reduce((sum, value) => sum + value, 0) / xs.length : null;
const keyOf = ({ episode, level, triggerDate }) => [episode, level, triggerDate].join(":");

function pairedReviewBasis(rows, market, valuations, protocol, from) {
  const price = (plan) => replayReviewEntries({ rows: plan, market, protocol, from }).history.events;
  const actual = price(rows);
  const indexProxy = price(rows.map((row) => {
    const nav = valuations.get(row.date);
    if (!(Number.isFinite(nav) && nav > 0)) throw new Error("No matching total-return value on " + row.date);
    return { ...row, nav };
  }));
  if (actual.length !== indexProxy.length) throw new Error("Changing valuation must not change the review dates");
  return actual.flatMap((event, i) => {
    const other = indexProxy[i];
    if (keyOf(other) !== keyOf(event) || other.date !== event.date || other.markDate !== event.markDate ||
        other.status !== event.status || other.drop !== event.drop) throw new Error("Review signals, settlement and principal must match");
    return event.status === "priced" ? [{ date: event.date, episode: event.episode, level: event.level, triggerDate: event.triggerDate,
      markDate: event.markDate, drop: event.drop, actualPercent: event.edges.oneAfterDrop, xndxPercent: other.edges.oneAfterDrop }] : [];
  });
}

function episodeAverage(rows, value) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.episode)) groups.set(row.episode, []);
    groups.get(row.episode).push(value(row));
  }
  return { episodes: groups.size, edge: mean([...groups.values()].map(mean)) };
}

function summary(rows) {
  const actual = episodeAverage(rows, (row) => row.actualPercent);
  const xndx = episodeAverage(rows, (row) => row.xndxPercent);
  const sign = (v) => Math.abs(v) <= EPS ? 0 : Math.sign(v);
  return { reviews: rows.length, episodes: actual.episodes, waits: rows.filter(({ drop }) => drop).length,
    actualPercent: actual.edge, xndxPercent: xndx.edge,
    xndxMinusActualPoints: rows.length ? xndx.edge - actual.edge : null,
    waitSignFlips: rows.filter(({ actualPercent, xndxPercent }) => sign(actualPercent) !== sign(xndxPercent)).length };
}

function compareFundCalendar(fundRows, usRows) {
  const bySignal = new Map(usRows.map((row) => [keyOf(row), row]));
  const fundSignals = new Set(fundRows.map(keyOf));
  const fundEpisodes = new Set(fundRows.map(({ episode }) => episode));
  const paired = fundRows.flatMap((row) => {
    const us = bySignal.get(keyOf(row));
    return us ? [{ ...row, usDate: us.date, usDrop: us.drop, usXndxPercent: us.xndxPercent,
      calendarAndInfoPoints: row.xndxPercent - us.xndxPercent,
      localNavPoints: row.actualPercent - row.xndxPercent }] : [];
  });
  const detail = (rows) => {
    const basis = summary(rows);
    const us = episodeAverage(rows, (row) => row.usXndxPercent).edge;
    const calendar = episodeAverage(rows, (row) => row.calendarAndInfoPoints).edge;
    const nav = episodeAverage(rows, (row) => row.localNavPoints).edge;
    if (rows.length && Math.abs(us + calendar + nav - basis.actualPercent) > EPS) {
      throw new Error("Calendar and NAV effects must reconcile to the same review cohort");
    }
    return { matchedReviews: basis.reviews, episodes: basis.episodes,
      differentEntryDates: rows.filter(({ date, usDate }) => date !== usDate).length,
      differentDropSignals: rows.filter(({ drop, usDrop }) => drop !== usDrop).length,
      usXndxPercent: us, fundCalendarXndxPercent: basis.xndxPercent, fundActualNavPercent: basis.actualPercent,
      calendarAndInformationPoints: calendar, actualNavMinusFundXndxPoints: nav };
  };
  const unmatched = ({ date, level, episode, triggerDate }) => ({ date, level, episode, triggerDate });
  return { all: detail(paired), without2020: detail(paired.filter(({ episode }) => !episode.startsWith("2020-"))),
    usOnlyReviewsInFundEpisodes: usRows.filter((row) => fundEpisodes.has(row.episode) && !fundSignals.has(keyOf(row))).map(unmatched),
    fundOnlyReviews: fundRows.filter((row) => !bySignal.has(keyOf(row))).map(unmatched), pairs: paired };
}

function buildReviewEntryBasis({ market, gross, cathay, southern, through, periods, protocol }) {
  if (periods?.length !== 3 || periods.at(-1).through !== through) throw new Error("Use the same reviewed Southern I endpoint across bases");
  const excludedSessionDates = ["2001-01-01", "2002-01-29", "2019-04-19"];
  const paired = omitKnownMismatches({ market, gross }, excludedSessionDates, FROM_YEAR, through);
  const closes = paired.market;
  const valuation = new Map(alignMarketCalendar(closes, paired.gross, FROM_YEAR, through).map(({ date, nav }) => [date, nav]));
  const usdRows = attachShortWaitSignals(closes.filter(({ date }) => date >= "2000-01-01" && date <= through)
    .map(({ date, adjustedClose }) => ({ date, nav: adjustedClose, headroom: Infinity, minOrderCents: 100 })), closes);
  const { rows: cathayCalendar } = prepareSouthernDealing({ market: closes, nav: cathay, from: "2011-01-01", through, protocol });
  const cathayRows = reserveModeledDca(attachShortWaitSignals(cathayCalendar, closes), protocol.ordinaryCents, 20000, 100)
    .map((row) => ({ ...row, headroom: row.netCapacityCents }));
  const { rows: southernCalendar } = continuousReplayRows(periods, protocol, closes, southern);
  const southernRows = configureCapacity(southernCalendar, protocol, "announced");
  const panels = Object.fromEntries(Object.entries({ us: usdRows, cathay: cathayRows, southern: southernRows }).map(([key, rows]) =>
    [key, pairedReviewBasis(rows, closes, valuation, protocol)]));
  return { scope: "historical_paired_valuation_and_execution_calendars_same_nasdaq_market_not_independent",
    through, fromYear: FROM_YEAR, excludedSessionDates,
    valuations: Object.fromEntries(Object.entries(panels).map(([key, rows]) => [key, { all: summary(rows),
      since2015: summary(rows.filter(({ date }) => date >= "2015-01-01")), rows }])),
    calendarTransfers: { cathay: compareFundCalendar(panels.cathay, panels.us),
      southern: compareFundCalendar(panels.southern, panels.us) } };
}

module.exports = { buildReviewEntryBasis, pairedReviewBasis, compareFundCalendar };
