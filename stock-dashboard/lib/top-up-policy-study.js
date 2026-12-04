const { isDate, validateDrawdownVxnInput } = require("./drawdown-vxn-study");
const { collectObservations } = require("./drawdown-vxn-top-up-study");

const LOOKBACK = 252;
const COOL_OFF = 63;
const DEADLINE = 22;
const HORIZONS = [126, 252];
const POLICIES = ["immediate", "fixedSplit", "macdSplit", "volatilitySplit", "deeperSplit"];
const round = (x) => Number(x.toFixed(4));
const pct = (ratio) => (ratio - 1) * 100;

function technicalFeatures(prices) {
  let fast = prices[0], slow = prices[0], signal = 0;
  return prices.map((close, i) => {
    fast += (close - fast) * 2 / 13;
    slow += (close - slow) * 2 / 27;
    const line = fast - slow;
    signal += (line - signal) * 2 / 10;
    let volatility = null;
    if (i >= 20) {
      const returns = Array.from({ length: 20 }, (_, j) => {
        const at = i - j;
        return Math.log(prices[at] / prices[at - 1]);
      });
      const mean = returns.reduce((a, b) => a + b, 0) / 20;
      volatility = Math.sqrt(returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / 19 * 252);
    }
    return { normalizedMacdHistogram: (line - signal) / close, volatility };
  });
}

function selectFunding(rows, minDepth, from, through) {
  let last = -Infinity;
  return rows.filter(({ date, index, drawdown }) => {
    if (date < from || date > through || drawdown + 1e-10 < minDepth || index - last < COOL_OFF) return false;
    last = index;
    return true;
  });
}

function planOrders(event, watchRows, features) {
  const first = event.index + 1;
  const maxSignal = event.index + DEADLINE;
  const next = (test) => watchRows.find((row) =>
    row.index > event.index && row.index < maxSignal && row.episode === event.episode && test(row))?.index ?? maxSignal;
  const split = (index) => [[first, 0.5], [index + 1, 0.5]];
  return {
    immediate: [[first, 1]],
    fixedSplit: split(maxSignal),
    macdSplit: split(next(({ index }) =>
      features[index].normalizedMacdHistogram > features[index - 5].normalizedMacdHistogram)),
    volatilitySplit: split(next(({ index }) => features[index].volatility < features[index - 20].volatility)),
    deeperSplit: split(next((row) => row.drawdown >= event.drawdown + 5))
  };
}

function valueAt(orders, prices, index, fundingIndex, cashAnnualYieldPercent) {
  const growth = (held) => (1 + cashAnnualYieldPercent / 100) ** (held / 252);
  return orders.reduce((total, [entry, principal]) =>
    total + principal * (entry <= index ? growth(entry - fundingIndex) * prices[index] / prices[entry]
      : growth(index - fundingIndex)), 0);
}

function scoreOrders(orders, prices, start, end, cashAnnualYieldPercent) {
  let low = 1;
  for (let i = start; i <= end; i++) {
    low = Math.min(low, valueAt(orders, prices, i, start, cashAnnualYieldPercent));
  }
  return {
    returnPercent: pct(valueAt(orders, prices, end, start, cashAnnualYieldPercent)),
    worstFromFundingPercent: pct(low)
  };
}

function calendarOrders(prices, fundingSignal) {
  const deadline = fundingSignal + DEADLINE;
  function entryAtDepth(depth) {
    for (let i = fundingSignal; i < deadline && i < prices.length; i++) {
      const high = Math.max(...prices.slice(i - LOOKBACK, i));
      if (prices[i] <= high * (1 - depth / 100)) return i + 1;
    }
    return deadline + 1;
  }
  return { atArrival: [[fundingSignal + 1, 1]], waitFor10: [[entryAtDepth(10), 1]], waitFor15: [[entryAtDepth(15), 1]] };
}

function summarizeCalendar(events) {
  const n = events.length;
  const average = (value) => n ? round(events.reduce((sum, event) => sum + value(event), 0) / n) : null;
  const byYear = new Map();
  for (const event of events) {
    const year = event.date.slice(0, 4);
    if (!byYear.has(year)) byYear.set(year, []);
    byYear.get(year).push(event);
  }
  return {
    fundingMonths: n,
    fundingYears: byYear.size,
    policies: Object.fromEntries(["atArrival", "waitFor10", "waitFor15"].map((key) => [key, {
      meanReturnPercent: average((event) => event[key].returnPercent),
      returnDeltaVsArrivalPoints: average((event) => event[key].returnPercent - event.atArrival.returnPercent),
      downsideDeltaVsArrivalPoints: average((event) => event[key].worstFromFundingPercent - event.atArrival.worstFromFundingPercent),
      delayedBuys: events.filter((event) => event.orders[key][0][0] > event.orders.atArrival[0][0]).length,
      deadlineBuys: key === "atArrival" ? 0 :
        events.filter((event) => event.orders[key][0][0] === event.orders.atArrival[0][0] + DEADLINE).length,
      yearsBetterReturnThanArrival: [...byYear.values()].filter((group) =>
        group.reduce((total, event) => total + event[key].returnPercent - event.atArrival.returnPercent, 0) > 1e-9).length
    }]))
  };
}

function summarize(events) {
  const episodeGroups = new Map();
  for (const event of events) {
    if (!episodeGroups.has(event.episode)) episodeGroups.set(event.episode, []);
    episodeGroups.get(event.episode).push(event);
  }
  const episodeAverage = (getValue) => {
    const groups = [...episodeGroups.values()];
    return groups.length ? round(groups.reduce((sum, group) =>
      sum + group.reduce((s, event) => s + getValue(event), 0) / group.length, 0) / groups.length) : null;
  };
  return {
    fundingWindows: events.length,
    episodes: episodeGroups.size,
    policies: Object.fromEntries(POLICIES.map((key) => [key, {
      meanReturnPercent: episodeAverage((event) => event[key].returnPercent),
      meanWorstFromFundingPercent: episodeAverage((event) => event[key].worstFromFundingPercent),
      returnDeltaVsImmediatePoints: episodeAverage((event) => event[key].returnPercent - event.immediate.returnPercent),
      downsideDeltaVsImmediatePoints: episodeAverage((event) =>
        event[key].worstFromFundingPercent - event.immediate.worstFromFundingPercent),
      returnDeltaVsFixedSplitPoints: episodeAverage((event) => event[key].returnPercent - event.fixedSplit.returnPercent),
      downsideDeltaVsFixedSplitPoints: episodeAverage((event) =>
        event[key].worstFromFundingPercent - event.fixedSplit.worstFromFundingPercent),
      windowsBetterReturnThanImmediate: events.filter((event) =>
        event[key].returnPercent > event.immediate.returnPercent + 1e-9).length,
      acceleratedSecondBuys: key === "immediate" ? 0 :
        events.filter((event) => event.orders[key][1][0] < event.orders.fixedSplit[1][0]).length
    }]))
  };
}

function buildTopUpPolicyStudy({
  sessions, developmentStart, testStart, confirmationStart, signalEnd, evaluationEnd, minimumFundingDrawdown = 10,
  cashAnnualYieldPercent = 0
}) {
  const dates = [developmentStart, testStart, confirmationStart, signalEnd, evaluationEnd];
  if (!dates.every(isDate) || dates.some((date, i) => i > 0 && date <= dates[i - 1])) {
    throw new Error("Provide strictly ordered developmentStart, testStart, confirmationStart, signalEnd and evaluationEnd");
  }
  if (![10, 15].includes(minimumFundingDrawdown) || !Number.isFinite(cashAnnualYieldPercent) ||
      cashAnnualYieldPercent < 0 || cashAnnualYieldPercent > 25) {
    throw new Error("Use funding drawdown 10 or 15 and a cash yield between 0 and 25 percent");
  }
  validateDrawdownVxnInput({ sessions, evaluationStart: developmentStart, evaluationEnd, drawdownPercent: 10 });
  if (sessions.findIndex((row) => row.date >= developmentStart) < LOOKBACK || sessions.at(-1).date < evaluationEnd) {
    throw new Error("Need 252 warmup sessions and price coverage through evaluationEnd");
  }
  const prices = sessions.map((row) => row.adjustedClose);
  const watch = collectObservations(sessions, evaluationEnd);
  const features = technicalFeatures(prices);
  const windows = selectFunding(watch, minimumFundingDrawdown, developmentStart, signalEnd)
    .map((event) => ({ ...event, orders: planOrders(event, watch, features) }));
  const calendar = sessions.flatMap(({ date }, index) => {
    if (date < developmentStart || date > signalEnd ||
        date.slice(0, 7) === sessions[index - 1]?.date.slice(0, 7)) return [];
    return [{ date, index, orders: calendarOrders(prices, index) }];
  });
  const periods = {
    development: { from: developmentStart, before: testStart },
    test: { from: testStart, before: confirmationStart },
    confirmation: { from: confirmationStart, before: null }
  };
  return {
    version: "top-up-policy-study-v1",
    rule: {
      developmentStart, testStart, confirmationStart, signalEnd, evaluationEnd, minimumFundingDrawdown,
      cashAnnualYieldPercent, fundingCoolOffSessions: COOL_OFF, deadlineSessions: DEADLINE,
      calendarFunding: "Equal extra money arrives on the first trading session of every US calendar month"
    },
    horizons: HORIZONS.map((holdingSessions) => {
      const mature = (events) => events.flatMap((event) => {
        const first = event.index + 1;
        const end = first + holdingSessions;
        if (!sessions[end] || sessions[end].date > evaluationEnd) return [];
        const outcomes = Object.fromEntries(Object.entries(event.orders).map(([key, orders]) =>
          [key, scoreOrders(orders, prices, first, end, cashAnnualYieldPercent)]));
        return [{ ...event, exitDate: sessions[end].date, ...outcomes }];
      });
      const closeWindows = mature(windows);
      const calendarWindows = mature(calendar);
      const pooled = closeWindows.filter((event) => event.date >= testStart && event.episode >= testStart);
      const belongs = (event, from, before) => event.date >= from && (!before || event.exitDate < before);
      return {
        holdingSessions, pooledAfterDevelopment: summarize(pooled),
        periods: Object.fromEntries(Object.entries(periods).map(([key, { from, before }]) =>
          [key, summarize(closeWindows.filter((event) => belongs(event, from, before) &&
            (key === "development" || event.episode >= from)))])),
        calendarFunding: {
          pooledAfterDevelopment: summarizeCalendar(calendarWindows.filter((event) => event.date >= testStart)),
          periods: Object.fromEntries(Object.entries(periods).map(([key, { from, before }]) =>
            [key, summarizeCalendar(calendarWindows.filter((event) => belongs(event, from, before)))]))
        }
      };
    })
  };
}

module.exports = { buildTopUpPolicyStudy, technicalFeatures, selectFunding, planOrders, scoreOrders, calendarOrders };
