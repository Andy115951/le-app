const { isDate } = require("./drawdown-vxn-study");
const { scanDrawdown } = require("./top-up-trend-study");
const { fillTrace } = require("./top-up-burst-study");
const { groupDecisionWindows } = require("./top-up-alert-split");

const LOOKBACK = 252, CALM = 22, WAIT = 22, SETTLEMENT = 5, EPS = 1e-8;
const PHASES = [1, 14, 28];
const SHIFTS = [1, 3, 5, 7, 11];
const STUDY_TERMS = { reservePercent: 50, purchaseFeeBps: 0 };
const mean = (xs) => xs.length ? xs.reduce((sum, n) => sum + n, 0) / xs.length : null;

function scanLocalDrawdownSnapshots(market, lookback = LOOKBACK, resetAfter = CALM) {
  const found = [];
  let round = null, calm = 0, high = [];
  for (let i = 0; i < market.length; i++) {
    const { date, adjustedClose: price } = market[i];
    while (high.length && high[0] < i - lookback) high.shift();
    if (i >= lookback) {
      const peak = market[high[0]].adjustedClose;
      let hits = [];
      if (price * 100 > peak * 90) {
        if (++calm === resetAfter) round = null;
      } else {
        calm = 0;
        if (!round) round = { start: date, hits: new Set(i === lookback ? [15, 20] : []) };
        hits = [15, 20].filter((level) => !round.hits.has(level) && price * 100 <= peak * (100 - level));
        for (const level of hits) round.hits.add(level);
      }
      found.push({ index: i, date, episode: round?.start ?? null, depth: Math.max(0, 100 * (1 - price / peak)), hits });
    }
    while (high.length && market[high.at(-1)].adjustedClose <= price) high.pop();
    high.push(i);
  }
  return found;
}

function scanLocalReviews(market, lookback = LOOKBACK, resetAfter = CALM) {
  return scanLocalDrawdownSnapshots(market, lookback, resetAfter).filter(({ hits }) => hits.length)
    .map(({ date, episode, hits }) => ({ date, episode, level: hits.at(-1) }));
}

function scanReboundReviews(market, resetAfter = CALM) {
  const reviews = [], reboundRearms = [];
  let peak = 0, round = null;
  for (const { date, adjustedClose: price } of market) {
    if (price >= peak) { peak = price; round = null; continue; }
    if (!round) {
      if (price * 100 > peak * 90) continue;
      round = { start: date, low: price, hits: new Set(), calm: 0, reboundPeak: 0 };
    }
    round.low = Math.min(round.low, price);
    const levels = [15, 20].filter((level) => !round.hits.has(level) && price * 100 <= peak * (100 - level));
    for (const level of levels) round.hits.add(level);
    if (levels.length) reviews.push({ date, episode: round.start, level: levels.at(-1) });

    if (price * 2 >= peak + round.low) {
      round.reboundPeak = Math.max(round.reboundPeak, price);
      if (++round.calm === resetAfter) {
        peak = round.reboundPeak;
        reboundRearms.push(date);
        round = null;
      }
    } else { round.calm = 0; round.reboundPeak = 0; }
  }
  return { reviews, reboundRearms };
}

function signalsForMarket(market, from, reboundReset) {
  const global = scanDrawdown(market, "history");
  const byDate = new Map(global.map((snapshot) => [snapshot.date, snapshot]));
  const globalReview = global.filter((row) => row.date >= from && row.hits.some((level) => level >= 15));
  const rebound = reboundReset ? scanReboundReviews(market) : null;
  const local = (rebound?.reviews ?? scanLocalReviews(market)).filter((row) => row.date >= from);
  const globalDates = new Set(globalReview.map(({ date }) => date));
  const added = local.filter(({ date }) => !globalDates.has(date)).map((row) =>
    ({ ...row, fullHistoryEpisode: byDate.get(row.date).episode }));
  let extraCounts = {};
  if (rebound) {
    const position = new Map(market.map(({ date }, i) => [date, i]));
    const windows = added.map(({ date }) => ({ signal: position.get(date), mark: position.get(date) + WAIT + SETTLEMENT + 1 }))
      .filter(({ mark }) => mark < market.length);
    extraCounts = { reboundRearms: rebound.reboundRearms.filter((date) => date >= from).length,
      addedMatureIndexWindows: windows.length, addedNonoverlapIndexBlocks: groupDecisionWindows(windows).length };
  }
  return { globalDates, added,
    counts: { fullHistoryDates: globalDates.size, localDates: local.length, addedDates: added.length,
      addedLocalRounds: new Set(added.map(({ episode }) => episode)).size,
      containingFullHistoryRounds: new Set(added.map(({ fullHistoryEpisode }) => fullHistoryEpisode).filter(Boolean)).size,
      addedBefore2015: added.filter(({ date }) => date < "2015-01-01").length,
      ...extraCounts } };
}

function dealingReviewDates(rows, market, globalDates, addedDates) {
  let next = 0;
  return rows.map(({ date }) => {
    let global = false, local = false;
    while (market[next]?.date < date) {
      const seen = market[next++].date;
      global ||= globalDates.has(seen);
      local ||= addedDates.has(seen);
    }
    return { global, local };
  });
}

function fundingSchedule(rows, from, through, day) {
  let index = 0;
  const arrivals = [];
  for (const month = new Date(from.slice(0, 7) + "-01"); month.toISOString().slice(0, 10) <= through;
    month.setUTCMonth(month.getUTCMonth() + 1)) {
    const target = month.toISOString().slice(0, 7) + "-" + day;
    if (target < from) continue;
    while (rows[index]?.date < target) index++;
    if (arrivals.at(-1)?.index === index) throw new Error("Two funding months cannot share the same modeled arrival date");
    if (rows[index + WAIT + SETTLEMENT]?.date <= through) arrivals.push({ index, nominal: target });
  }
  return arrivals;
}

const fundingDates = (...args) => fundingSchedule(...args).map(({ index }) => index);

function rotatedComparators(base, candidate) {
  const groups = new Map();
  base.forEach((lag, i) => {
    if (!groups.has(lag)) groups.set(lag, []);
    groups.get(lag).push(i);
  });
  const seen = new Set([candidate.join(",")]);
  return SHIFTS.flatMap((shift) => {
    const lags = candidate.slice();
    for (const indices of groups.values()) {
      for (const [i, at] of indices.entries()) lags[at] = candidate[indices[(i + shift) % indices.length]];
    }
    const key = lags.join(",");
    if (seen.has(key)) return [];
    seen.add(key);
    return [lags];
  });
}

function evaluateLane(rows, reviews, arrivals, size) {
  if (!arrivals.length) return { status: "no_complete_months", months: 0 };
  const deadline = arrivals.at(-1) + WAIT + SETTLEMENT;
  const depositIndices = new Set(arrivals);
  const plan = rows.slice(arrivals[0], deadline + 1).map((row, i) =>
    ({ ...row, i, deposit: depositIndices.has(arrivals[0] + i) }));
  const firstReview = (i, test) => {
    for (let offset = 0; offset < WAIT; offset++) if (test(reviews[i + offset])) return offset;
    return WAIT;
  };
  const globalLags = arrivals.map((i) => firstReview(i, (day) => day.global));
  const combinedLags = arrivals.map((i) => firstReview(i, (day) => day.global || day.local));
  const controls = rotatedComparators(globalLags, combinedLags);
  const principal = size * arrivals.length;
  const run = (lags) => {
    const trace = fillTrace(plan, size, STUDY_TERMS, lags);
    let cash = 0, cashDays = 0;
    for (const { i, deposit } of plan) {
      cash += (deposit ? size : 0) - trace.amounts[i];
      cashDays += cash;
    }
    if (cash + trace.invested !== principal) throw new Error("Cash and filled principal do not reconcile");
    return { cents: trace.markedFundCents, full: trace.invested === principal, cashDays: cashDays / principal };
  };
  const immediate = run();
  const global = run(globalLags);
  const combined = run(combinedLags);
  const comparators = controls.map(run);
  const matched = immediate.full && global.full && combined.full;
  const controlsMatched = matched && comparators.every(({ full }) => full);
  const edge = (value, reference) => (value / reference - 1) * 100;
  return { status: matched ? "priced" : "unmatched_principal", months: arrivals.length,
    start: plan[0].date, mark: plan.at(-1).date, principalCents: principal,
    acceleratedByLocal: combinedLags.filter((lag, i) => lag < globalLags[i]).length,
    globalVsEarliestPercent: matched ? edge(global.cents, immediate.cents) : null,
    plusLocalVsEarliestPercent: matched ? edge(combined.cents, immediate.cents) : null,
    plusLocalVsGlobalPercent: matched ? edge(combined.cents, global.cents) : null,
    sameDelayControls: comparators.length,
    plusLocalVsSameDelayControlPercent: controlsMatched && comparators.length ? edge(combined.cents, mean(comparators.map(({ cents }) => cents))) : null,
    meanActualCashDays: { earliest: immediate.cashDays, global: global.cashDays, plusLocal: combined.cashDays,
      sameDelayControl: mean(comparators.map(({ cashDays }) => cashDays)) } };
}

function reviewResetStudy({ market, rows, from, size = 4000, split = "2015-01-01", reboundReset = false }) {
  const sorted = (series) => series?.length && series.every(({ date }, i) => isDate(date) && (!i || date > series[i - 1].date));
  if (!isDate(from) || !isDate(split) || !Number.isSafeInteger(size) || size < 2 || !sorted(market) || !sorted(rows) ||
      market.filter(({ date }) => date < from).length < LOOKBACK ||
      market.some(({ adjustedClose }) => !Number.isFinite(adjustedClose) || adjustedClose <= 0) ||
      rows.some(({ nav, headroom, minOrderCents, date }) => !(Number.isFinite(nav) && nav > 0) ||
        !(headroom === Infinity || Number.isSafeInteger(headroom) && headroom >= 0) ||
        !Number.isSafeInteger(minOrderCents) || minOrderCents <= 0 || date < from || date > market.at(-1).date)) {
    throw new Error("Use chronological price and dealing series, verified capacities and a full 252-close warmup");
  }
  const signal = signalsForMarket(market, from, reboundReset);
  const dayReviews = dealingReviewDates(rows, market, signal.globalDates, new Set(signal.added.map(({ date }) => date)));
  const through = rows.at(-1).date;
  const before = new Date(Date.parse(split) - 86400000).toISOString().slice(0, 10);
  const panel = (start, end) => Object.fromEntries(PHASES.map((day) => [day,
    evaluateLane(rows, dayReviews, fundingDates(rows, start, end, String(day).padStart(2, "0")), size)]));
  return { scope: "historical_local_review_union_equal_monthly_cash_and_shared_capacity",
    from, through, split, size, lookback: reboundReset ? null : LOOKBACK, resetAfter: CALM, wait: WAIT, settlement: SETTLEMENT,
    ...(reboundReset ? { resetRule: "half_drawdown_recovered_for_22_closes_or_full_recovery" } : {}),
    marketSignals: signal.counts, addedSignals: signal.added,
    full: panel(from, through), earlier: panel(from, before), later: panel(from > split ? from : split, through) };
}

module.exports = { scanLocalReviews, scanLocalDrawdownSnapshots, scanReboundReviews, reviewResetStudy, dealingReviewDates, rotatedComparators,
  fundingDates, fundingSchedule };
