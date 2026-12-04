const { alignReviewEntries } = require("./top-up-review-entry");
const { fillTrace } = require("./top-up-burst-study");
const { pairedFundCalendars } = require("./top-up-fund-nav-transfer");

const DEADLINE = 5, MARK = 22, EPS = 1e-9;
const TERMS = { budgetCents: 4000, reservePercent: 50, purchaseFeeBps: 0 };
const RULES = ["earliest", "fixedOne", "fixedFive", "recoverPreReviewClose", "twoFreshUpCloses", "freshDipOnePercent"];
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

function releaseLags(market, known, first, triggerIndex) {
  const initialIndex = known[first];
  const reference = market[initialIndex].adjustedClose;
  const target = market[triggerIndex - 1].adjustedClose;
  const results = { earliest: 0, fixedOne: 1, fixedFive: DEADLINE,
    recoverPreReviewClose: reference >= target ? 0 : DEADLINE,
    twoFreshUpCloses: DEADLINE, freshDipOnePercent: DEADLINE };
  for (let lag = 1; lag < DEADLINE; lag++) {
    const index = known[first + lag];
    const last = market[index].adjustedClose;
    if (results.recoverPreReviewClose === DEADLINE && last >= target) results.recoverPreReviewClose = lag;
    if (index - initialIndex >= 2 && results.twoFreshUpCloses === DEADLINE &&
        last > market[index - 1].adjustedClose && market[index - 1].adjustedClose > market[index - 2].adjustedClose) {
      results.twoFreshUpCloses = lag;
    }
    if (results.freshDipOnePercent === DEADLINE && last <= reference * 0.99) results.freshDipOnePercent = lag;
  }
  return results;
}

function knownBeforeCutoff(rows, market) {
  let cursor = -1;
  return rows.map(({ date }) => {
    while (market[cursor + 1]?.date < date) cursor++;
    return cursor;
  });
}

function priceReviews(market, rows, from) {
  const known = knownBeforeCutoff(rows[0], market);
  const byDate = new Map(market.map(({ date }, i) => [date, i]));
  const reviews = alignReviewEntries(rows[0], market, "history").filter(({ date }) => date >= from);
  const priced = reviews.flatMap(({ index, triggerDate, ...event }) => {
    if (!rows[0][index + MARK]) return [];
    const trigger = byDate.get(triggerDate);
    if (!trigger || known[index] < trigger) throw new Error("Each funded review needs its observable triggering close");
    const waits = releaseLags(market, known, index, trigger);
    const values = rows.map((schedule) => {
      const plan = schedule.slice(index, index + MARK + 1).map((row, i) => ({ ...row, i, deposit: i === 0 }));
      const runs = Array.from({ length: DEADLINE + 1 }, (_, lag) => fillTrace(plan, TERMS.budgetCents, TERMS, [lag]));
      if (runs.some(({ invested }) => invested !== TERMS.budgetCents)) throw new Error("Every replay arm must invest the same fully deployed principal");
      return runs.map(({ markedFundCents }) => 100 * (markedFundCents / runs[0].markedFundCents - 1));
    });
    return [{ ...event, triggerDate, mark: rows[0][index + MARK].date, waits, values }];
  });
  return { pending: reviews.length - priced.length, priced };
}

function summarize(events, valuations) {
  const episodeIds = [...new Set(events.map(({ episode }) => episode))];
  const groups = new Map([15, 20].map((level) => [level, events.filter((row) => row.level === level)]));
  const summarizeFund = (rule, fund) => {
    const allValues = events.map(({ waits, values }) => values[fund][waits[rule]]);
    const controls = events.map(({ level, values }) =>
      mean(groups.get(level).map(({ waits }) => values[fund][waits[rule]])));
    const episodeValues = episodeIds.map((ep) => mean(allValues.filter((_, i) => events[i].episode === ep)));
    const episodeControl = episodeIds.map((ep) =>
      mean(allValues.flatMap((value, i) => events[i].episode === ep ? [value - controls[i]] : [])));
    return { meanByEpisodePercent: mean(episodeValues), winsByEpisode: episodeValues.filter((value) => value > EPS).length,
      weakestOmissionPercent: episodeValues.length > 1 ? mean(episodeValues.toSorted((a, b) => a - b).slice(0, -1)) : null,
      versusMatchedWaitPoints: mean(episodeControl) };
  };
  return { reviews: events.length, episodes: episodeIds.length,
    rules: Object.fromEntries(RULES.map((rule) => [rule, {
      beforeDeadline: events.filter(({ waits }) => waits[rule] < DEADLINE).length,
      averageDelay: mean(events.map(({ waits }) => waits[rule])),
      funds: Object.fromEntries(valuations.map((name, fund) => [name, summarizeFund(rule, fund)]))
    }])) };
}

function auditReviewRebound({ market, reference, other, from, through }) {
  const paired = pairedFundCalendars({ reference, other, from, through });
  if (!market.length || market[0].date >= from || paired.calendar.at(-1) !== through || market.at(-1).date < through) {
    throw new Error("A checked common fund endpoint and preceding index history are required");
  }
  const uncapped = { headroom: Infinity, minOrderCents: 100 };
  const usdRows = market.filter(({ date }) => date >= "1990-01-01" && date <= through)
    .map(({ date, adjustedClose }) => ({ date, nav: adjustedClose, ...uncapped }));
  const report = ({ pending, priced }, names) => ({
    pending, all: summarize(priced, names),
    since2015: summarize(priced.filter(({ date }) => date >= "2015-01-01"), names),
    since2015Without2020: summarize(priced.filter(({ date, episode }) => date >= "2015-01-01" && !episode.startsWith("2020-")), names)
  });
  return { scope: "historical_first_review_equal_funded_principal_uncapped_no_live_rule_change",
    through, commonFundDays: paired.calendar.length,
    nasdaqProxy: report(priceReviews(market, [usdRows], "1990-01-01"), ["ndx"]),
    matchedFunds: report(priceReviews(market, paired.rows, from), ["cathay", "guangfa"]) };
}

module.exports = { releaseLags, knownBeforeCutoff, priceReviews, auditReviewRebound };
