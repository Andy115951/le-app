const { prepareSouthernDealing, reserveModeledDca } = require("./qdii-southern-minimum-study");
const { replaySingleRelease } = require("./qdii-southern-entry-attribution");
const { attachShortWaitSignals, fundingDates } = require("./top-up-short-wait");
const { scanDrawdown } = require("./top-up-trend-study");

const CAP = 20000, MIN = 100, EPS = 1e-8;
const PEAK_WINDOW = 252, DEEP = 10;
const PAYDAYS = [1, 7, 14, 21, 28];
const MODES = ["lockedEpisode", "trailing252"];
const mean = (arr) => arr.length ? arr.reduce((sum, x) => sum + x, 0) / arr.length : null;

function attachStressStates(rows, market) {
  const episodes = scanDrawdown(market, "rolling252");
  const known = new Map(market.map(({ date }, index) => [date, index]));
  return attachShortWaitSignals(rows, market).map((day) => {
    const index = known.get(day.priorCloseDate);
    if (index < PEAK_WINDOW || !episodes[index]) throw new Error("Stress attribution needs 252 preceding closes");
    const recent = market[index].adjustedClose;
    const trailingPeak = Math.max(...market.slice(index - PEAK_WINDOW, index).map(({ adjustedClose }) => adjustedClose));
    return { ...day, episode: episodes[index].episode, lockedEpisode: episodes[index].depth,
      trailing252: Math.max(0, 100 * (1 - recent / trailingPeak)) };
  });
}

function isStress(row, mode) {
  return row.bucket === "drop" && row[mode] >= DEEP - EPS && row.episode !== null;
}

function disjointWindows(rows) {
  let through = "";
  return rows.filter(({ from, mark }) => {
    if (from <= through) return false;
    through = mark;
    return true;
  });
}

function groupStress(eligible) {
  const groups = new Map();
  for (const row of eligible) {
    const same = groups.get(row.episode) ?? [];
    same.push(row.edge);
    groups.set(row.episode, same);
  }
  const estimates = [...groups.values()].map(mean);
  const omit = estimates.map((_, i) => mean(estimates.filter((_, k) => i !== k))).filter((v) => v !== null);
  return { triggeredLots: eligible.length, episodes: groups.size,
    lotMeanPercent: mean(eligible.map(({ edge }) => edge)), meanPerEpisodePercent: mean(estimates),
    positiveEpisodes: estimates.filter((n) => n > EPS).length,
    nonoverlappingWindows: disjointWindows(eligible).length,
    leaveOneEpisodeOutRangePercent: omit.length ? [Math.min(...omit), Math.max(...omit)] : null };
}

function summarize(lots, mode) {
  const matched = lots.filter(({ edge }) => edge !== null);
  const focused = matched.filter((row) => isStress(row, mode));
  const otherDrop = matched.filter((row) => row.bucket === "drop" && !isStress(row, mode));
  return { matchedLots: matched.length, aggregatePolicyEdgePercent: mean(matched.map((row) => isStress(row, mode) ? row.edge : 0)),
    stress: groupStress(focused),
    before2015: groupStress(focused.filter(({ mark }) => mark < "2015-01-01")),
    since2015: groupStress(focused.filter(({ from }) => from >= "2015-01-01")),
    otherPriorDrops: { lots: otherDrop.length, meanOneDayEdgePercent: mean(otherDrop.map(({ edge }) => edge)) } };
}

function priceStressShortLots(options) {
  const { market, nav, protocol } = options;
  if (protocol?.waitSessions !== 22 || protocol.reservePercent !== 50) throw new Error("Keep the fixed 50/50 and 22-day mark");
  const { rows } = prepareSouthernDealing({ ...options, nav: nav ?? market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose })) });
  const daily = reserveModeledDca(attachStressStates(rows, market), protocol.ordinaryCents, CAP, MIN);
  const priced = daily.flatMap(({ index, date, bucket, priorCloseDate, previousReturnPercent, episode, lockedEpisode, trailing252 }) => {
    const last = daily[index + protocol.waitSessions];
    if (!last) return [];
    const days = daily.slice(index, last.index + 1);
    const earliest = replaySingleRelease(days, 0, protocol), one = replaySingleRelease(days, 1, protocol);
    const matched = earliest.investedCents === protocol.budgetCents && earliest.investedCents === one.investedCents;
    return [{ from: date, mark: last.date, index, bucket, priorCloseDate, previousReturnPercent,
      episode, lockedEpisode, trailing252, edge: matched ? (one.valueCents / earliest.valueCents - 1) * 100 : null }];
  });
  return { daily, priced };
}

function buildStressShortStudy(options) {
  const { nav, protocol, from, through } = options;
  const { daily, priced } = priceStressShortLots(options);
  const describe = (lots) => Object.fromEntries(MODES.map((mode) => [mode, summarize(lots, mode)]));
  return { version: "top-up-stress-short-v1", scope: "historical_paired_review_not_new_funding",
    basis: nav ? "southern_i_rmb_nav" : "ndx_close_proxy", from, through, peakSessions: PEAK_WINDOW,
    dailyDropPercent: 2, minimumDrawdownPercent: DEEP, markAfterSessions: protocol.waitSessions,
    paydays: Object.fromEntries(PAYDAYS.map((day) => [day, describe(fundingDates(daily, day).flatMap(({ index }) => priced[index] ?? []))])),
    hypotheticalDailyReview: describe(priced) };
}

module.exports = { attachStressStates, buildStressShortStudy, groupStress, priceStressShortLots };
