const { scanDrawdown } = require("./top-up-trend-study");
const { fundingSchedule } = require("./top-up-local-reset-review");
const { knownAtOpen } = require("./top-up-review-opportunity");
const { EPS, mean, priceWindow } = require("./qdii-shallow-alert-ledger");

const LAGS = [1, 2, 5], SCHEDULES = [1, 14, 28], COST = 10;
const qualifying = (prior, hits) => prior?.episode && prior.depth + EPS >= 15 && !hits.some((row) =>
  row.episode === prior.episode && row.hits.some((n) => n >= 15));

function aggregate(rows, lag, path) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.episode)) groups.set(row.episode, []);
    groups.get(row.episode).push(row[path][lag]);
  }
  const ranked = [...groups].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const largest = ranked[0];
  const roundAverages = ranked.map(([, values]) => mean(values));
  return { matchedLots: rows.length, distinctRounds: groups.size, meanByLotPercent: mean(rows.map((row) => row[path][lag])),
    meanByRoundPercent: mean(roundAverages), positiveRounds: roundAverages.filter((value) => value > EPS).length,
    withoutLargestRoundPercent: mean(roundAverages.slice(1)),
    worstOmitOneRoundPercent: roundAverages.length > 1 ? mean(roundAverages.toSorted((a, b) => a - b).slice(0, -1)) : null,
    largestRound: largest ? { firstReminderDate: largest[0], lots: largest[1].length, meanPercent: roundAverages[0] } : null };
}

function worstSingleMiss(rows, lag, timelyMean) {
  if (!rows.length) return null;
  const counts = new Map();
  for (const { episode } of rows) counts.set(episode, (counts.get(episode) ?? 0) + 1);
  const changes = rows.map(({ episode, onTime, late }) => (late[lag] - onTime[lag]) / (counts.size * counts.get(episode)));
  return timelyMean + Math.min(0, ...changes);
}

function studyFundedDepthShort({ rows, market, protocol, size, from = rows[0]?.date }) {
  if (!rows.length || protocol.reservePercent !== 50 || !Number.isSafeInteger(size) || size <= 1) {
    throw new Error("Use a nonempty dealing history, the unchanged half-lot rule and a positive funded amount");
  }
  const { byDay, knownCloses } = knownAtOpen(scanDrawdown(market, "history"), rows.map(({ date }) => date));
  const through = rows.at(-1).date;
  return { scope: "historical_existing_depth_fixed_lag_sensitivity_not_adoption", from, through, size,
    reservePercent: 50, shiftPremiumBps: COST, schedules: SCHEDULES.map((payday) => {
      const funding = fundingSchedule(rows, from, through, String(payday).padStart(2, "0"));
      const selected = funding.filter(({ index }) => qualifying(knownCloses[index], byDay[index]));
      const paired = selected.flatMap(({ index, nominal }) => {
        const { episode } = knownCloses[index];
        const lateEligible = knownCloses[index + 1]?.episode === episode && qualifying(knownCloses[index + 1], byDay[index + 1]);
        const reprice = (start, useLag) => Object.fromEntries(LAGS.map((lag) => [lag,
          priceWindow(rows, start, index + 27, size, protocol, useLag ? lag : 0, COST)?.edgePercent ?? null]));
        const onTime = reprice(index, true), late = reprice(index + 1, lateEligible);
        if (![...Object.values(onTime), ...Object.values(late)].every(Number.isFinite)) return [];
        const worstReceipt = Object.fromEntries(LAGS.map((lag) => [lag, Math.min(onTime[lag], late[lag])]));
        return [{ nominal, firstOpening: rows[index].date, episode, lateUsesEarliest: !lateEligible, onTime, late, worstReceipt }];
      });
      const panel = (events) => ({ matchedLots: events.length, lateUsesEarliest: events.filter((row) => row.lateUsesEarliest).length,
        paths: Object.fromEntries(LAGS.map((lag) => {
          const onTime = aggregate(events, lag, "onTime");
          return [lag, { onTime, late: aggregate(events, lag, "late"), worstReceipt: aggregate(events, lag, "worstReceipt"),
            worstSingleMissPercent: worstSingleMiss(events, lag, onTime.meanByRoundPercent) }];
        })) });
      return { payday, fundedMonthsWithFullHorizon: funding.length, existingDeepLots: selected.length,
        excludedUnmatched: selected.length - paired.length, full: panel(paired),
        since2015: panel(paired.filter(({ nominal }) => nominal >= "2015-01-01")), events: paired };
    }) };
}

module.exports = { studyFundedDepthShort, aggregate, worstSingleMiss, qualifying };
