const { isDate, validateDrawdownVxnInput } = require("./drawdown-vxn-study");
const { scoreOrders } = require("./top-up-policy-study");

const LOOKBACK = 252;
const TREND_MONTHS = 10;
const DEADLINE = 22;
const HORIZONS = [126, 252];
const POLICIES = ["immediate", "fixedDelay", "trendDelay", "fixedSplit", "trendSplit"];
const MIN_SCREEN_EPISODES = 10;
const EPSILON = 1e-9;
const average = (values) => values.reduce((sum, x) => sum + x, 0) / values.length;
const round = (value) => Number.isFinite(value) ? Number(value.toFixed(4)) : null;

function completedMonthTrend(sessions) {
  const closes = [];
  let regime = null;
  return sessions.map(({ date }, index) => {
    const prior = sessions[index - 1];
    if (prior && date.slice(0, 7) !== prior.date.slice(0, 7)) {
      // The first input month may be partial; its final close is still valid for the SMA.
      closes.push(prior.adjustedClose);
      if (closes.length > TREND_MONTHS) closes.shift();
      if (closes.length === TREND_MONTHS) regime = {
        observedOn: prior.date,
        above: prior.adjustedClose >= average(closes)
      };
    }
    return regime;
  });
}

function scanDrawdown(sessions, peakMode) {
  const snapshots = [];
  let peak = 0;
  let episode = null;
  for (let i = 0; i < sessions.length; i++) {
    const { date, adjustedClose: close } = sessions[i];
    if (episode && close >= episode.peak) episode = null;
    if (!episode) {
      if (peakMode === "history") peak = Math.max(peak, close);
      else {
        if (i < LOOKBACK) { snapshots.push(null); continue; }
        peak = Math.max(...sessions.slice(i - LOOKBACK, i).map((row) => row.adjustedClose));
      }
      if (close <= peak * 0.9) episode = {
        peak, date, touched: new Set(peakMode === "rolling252" && i === LOOKBACK ? [10, 15, 20] : [])
      };
    }
    const reference = episode?.peak ?? peak;
    const hits = episode ? [10, 15, 20].filter((level) =>
      !episode.touched.has(level) && close <= reference * (1 - level / 100)) : [];
    for (const level of hits) episode.touched.add(level);
    snapshots.push({ index: i, date, episode: episode?.date ?? null, depth: Math.max(0, 100 * (1 - close / reference)), hits });
  }
  return snapshots;
}

function firstReviewSignals(sessions, peakMode) {
  return scanDrawdown(sessions, peakMode).flatMap((row) => {
    const hits = row?.hits.filter((level) => level >= 15) ?? [];
    if (!hits.length) return [];
    const { index, date, episode } = row;
    return [{ index, date, episode, level: hits.at(-1), combined: hits.length === 2 }];
  });
}

function planTrendOrders(index, trend, executionLagSessions) {
  const first = index + executionLagSessions;
  const deadline = first + DEADLINE;
  let confirmed = first;
  // Never count an unavailable trend as a reason to defer already earmarked cash.
  if (trend[index]?.above === false) {
    confirmed = deadline;
    for (let i = index + 1; i < index + DEADLINE; i++) {
      if (trend[i]?.above) {
        confirmed = i + executionLagSessions;
        break;
      }
    }
  }
  const split = (entry) => entry === first ? [[first, 1]] : [[first, 0.5], [entry, 0.5]];
  return {
    immediate: [[first, 1]], fixedDelay: [[deadline, 1]], trendDelay: [[confirmed, 1]],
    fixedSplit: split(deadline), trendSplit: split(confirmed)
  };
}

function groupsOf(windows) {
  const groups = new Map();
  for (const window of windows) {
    if (!groups.has(window.episode)) groups.set(window.episode, []);
    groups.get(window.episode).push(window);
  }
  return [...groups.values()];
}

function nonoverlapping(windows) {
  let lastExit = -1;
  return windows.filter(({ start, end }) => {
    if (start <= lastExit) return false;
    lastExit = end;
    return true;
  });
}

function decimals(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = (sorted.length - 1) / 2;
  return {
    mean: round(average(sorted)),
    median: sorted.length ? round((sorted[Math.floor(mid)] + sorted[Math.ceil(mid)]) / 2) : null,
    worstLeaveOneOutMean: sorted.length >= 2 ? round(average(sorted.slice(0, -1))) : null
  };
}

function summarize(windows) {
  const groups = groupsOf(windows);
  const paired = (key, metric, baseline) => groups.map((group) => average(group.map(({ scores }) =>
    scores[key][metric] - scores[baseline][metric])));
  return {
    reviews: windows.length, episodes: groups.length,
    reviewsByLevel: Object.fromEntries([15, 20].map((level) => [level, windows.filter((w) => w.level === level).length])),
    combinedReviews: windows.filter((w) => w.combined).length,
    belowTrendAtReview: windows.filter((w) => w.aboveTrend === false).length,
    missingTrendAtReview: windows.filter((w) => w.aboveTrend == null).length,
    policies: Object.fromEntries(POLICIES.map((key) => {
      const returns = paired(key, "returnPercent", "immediate");
      const downside = paired(key, "worstFromFundingPercent", "immediate");
      const fixed = key === "trendDelay" ? "fixedDelay" : key === "trendSplit" ? "fixedSplit" : null;
      return [key, {
        meanReturnPercent: round(average(groups.map((group) => average(group.map((w) => w.scores[key].returnPercent))))),
        returnDeltaPoints: decimals(returns), downsideDeltaPoints: decimals(downside),
        betterEpisodes: returns.filter((v) => v > EPSILON).length,
        worseEpisodes: returns.filter((v) => v < -EPSILON).length,
        delayedReviews: windows.filter(({ orders, start }) => orders[key].at(-1)[0] > start).length,
        deadlineReviews: windows.filter(({ orders, start }) => orders[key].at(-1)[0] === start + DEADLINE).length,
        ...(fixed ? { returnDeltaVsEqualFixedWaitPoints: decimals(paired(key, "returnPercent", fixed)) } : {})
      }];
    }))
  };
}

function assessTrend(horizons) {
  if (horizons.some(({ holdout, periods }) => holdout.episodes < MIN_SCREEN_EPISODES ||
      periods.test.episodes < 2 || periods.confirmation.episodes < 2)) {
    return { status: "insufficient_episodes", candidates: [] };
  }
  const candidates = POLICIES.slice(1).filter((key) => horizons.every(({ holdout, periods, disjointHoldout }) => {
    const policy = holdout.policies[key];
    const vsFixed = policy.returnDeltaVsEqualFixedWaitPoints;
    return policy.returnDeltaPoints.worstLeaveOneOutMean > 0 && policy.returnDeltaPoints.median > 0 &&
      policy.downsideDeltaPoints.mean >= 0 && (!vsFixed || vsFixed.mean > 0) &&
      periods.test.policies[key].returnDeltaPoints.mean > 0 && periods.confirmation.policies[key].returnDeltaPoints.mean > 0 &&
      disjointHoldout.policies[key].returnDeltaPoints.mean > 0;
  }));
  return { status: candidates.length ? "candidate_for_prospective_validation" : "no_robust_improvement", candidates };
}

function buildTopUpTrendStudy({ sessions, developmentStart, testStart, confirmationStart, signalEnd, evaluationEnd,
  peakMode = "history", executionLagSessions = 1, cashAnnualYieldPercent = 0 }) {
  const dates = [developmentStart, testStart, confirmationStart, signalEnd, evaluationEnd];
  if (!dates.every(isDate) || dates.some((date, i) => i && date <= dates[i - 1])) {
    throw new Error("Provide strictly ordered developmentStart, testStart, confirmationStart, signalEnd and evaluationEnd");
  }
  if (!["history", "rolling252"].includes(peakMode) || ![1, 2, 3].includes(executionLagSessions) ||
      !Number.isFinite(cashAnnualYieldPercent) || cashAnnualYieldPercent < 0 || cashAnnualYieldPercent > 25) {
    throw new Error("Use history/rolling252 peak mode, 1-3 execution lag sessions and 0-25 percent cash yield");
  }
  validateDrawdownVxnInput({ sessions, evaluationStart: developmentStart, evaluationEnd, drawdownPercent: 10 });
  if (sessions.findIndex((row) => row.date >= developmentStart) < LOOKBACK || sessions.at(-1).date < evaluationEnd) {
    throw new Error("Need 252 warmup sessions and price coverage through evaluationEnd");
  }

  const bars = sessions.filter(({ date }) => date <= evaluationEnd);
  const prices = bars.map(({ adjustedClose }) => adjustedClose);
  const trend = completedMonthTrend(bars);
  const reviews = firstReviewSignals(bars, peakMode).filter(({ date }) => date >= developmentStart && date <= signalEnd);
  const horizons = HORIZONS.map((holdingSessions) => {
    const mature = reviews.flatMap((review) => {
      const start = review.index + executionLagSessions;
      const end = start + holdingSessions;
      if (!bars[end]) return [];
      const orders = planTrendOrders(review.index, trend, executionLagSessions);
      const scores = Object.fromEntries(POLICIES.map((key) =>
        [key, scoreOrders(orders[key], prices, start, end, cashAnnualYieldPercent)]));
      return [{ ...review, start, end, exitDate: bars[end].date, aboveTrend: trend[review.index]?.above, orders, scores }];
    });
    const holdout = mature.filter((w) => w.episode >= testStart);
    return {
      holdingSessions, unmaturedReviews: reviews.length - mature.length,
      periods: {
        development: summarize(mature.filter((w) => w.exitDate < testStart)),
        test: summarize(holdout.filter((w) => w.exitDate < confirmationStart)),
        confirmation: summarize(holdout.filter((w) => w.episode >= confirmationStart))
      },
      holdout: summarize(holdout),
      disjointHoldout: summarize(nonoverlapping(holdout)),
      holdoutByLevel: Object.fromEntries([15, 20].map((level) => [level, summarize(holdout.filter((w) => w.level === level))])),
      holdoutReviews: holdout.map(({ date, episode, level, combined, exitDate, aboveTrend, orders, scores }) => ({
        date, episode, level, combined, exitDate, aboveTrend: aboveTrend ?? null,
        policies: Object.fromEntries(POLICIES.map((key) => [key, {
          orders: orders[key].map(([entry, fraction]) => ({ tradeDate: bars[entry].date, fraction })),
          returnPercent: round(scores[key].returnPercent),
          worstFromFundingPercent: round(scores[key].worstFromFundingPercent)
        }]))
      }))
    };
  });
  return {
    version: "top-up-trend-v1", coverage: { from: bars[0].date, through: bars.at(-1).date, sessions: bars.length },
    rule: { developmentStart, testStart, confirmationStart, signalEnd, evaluationEnd, peakMode, executionLagSessions,
      cashAnnualYieldPercent, trendMonths: TREND_MONTHS, deadlineSessions: DEADLINE, minimumScreenEpisodes: MIN_SCREEN_EPISODES },
    horizons, assessment: assessTrend(horizons)
  };
}

module.exports = { buildTopUpTrendStudy, completedMonthTrend, firstReviewSignals, planTrendOrders, scanDrawdown };
