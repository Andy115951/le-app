const { replaySouthernSharedQueue } = require("./qdii-southern-shared-queue");
const { queueReleaseFrontier } = require("./top-up-queue-release-frontier");

const PAYDAYS = [1, 14, 28], EPS = 1e-8;
const TAILS = [25, 50, 75, 100];
const monthAt = (from, offset) => {
  const date = new Date(from.slice(0, 7) + "-01");
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 10);
};
const mean = (xs) => xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;

function matureQueuePlans(rows, from, waitSessions) {
  if (!rows.length || rows.some(({ index, date }, i) => index !== i || (i > 0 && date <= rows[i - 1].date))) {
    throw new Error("Queue needs continuous ordered dealing indices");
  }
  const first = monthAt(from, from.endsWith("-01") ? 0 : 1);
  const months = [];
  for (let start = first; start <= rows.at(-1).date; start = monthAt(start, 1)) {
    const next = monthAt(start, 1);
    const end = rows.findLastIndex(({ date }) => date < next);
    const deposits = PAYDAYS.map((day) => rows.find(({ date }) => date >= start.slice(0, 7) + "-" + String(day).padStart(2, "0")));
    if (end < 0 || !rows[end].date.startsWith(start.slice(0, 7)) || deposits.some((row) => !row)) break;
    const markIndex = Math.max(end, ...deposits.map(({ index }) => index)) + waitSessions;
    if (!rows[markIndex]) break;
    months.push({ start, next, markIndex, deposits });
  }
  return months;
}

function replayPayoffQueue({ rows, from, protocol, sizes, challengers, direction, includeTailSensitivity = false, includeQueueFrontier = false,
  frontierDepthAt = null, includeCancelOne = false }) {
  if (includeTailSensitivity && protocol.reservePercent !== 50) throw new Error("Tail sensitivity reuses the original half-lot policy");
  if (includeQueueFrontier && (!challengers.fixedFit || protocol.reservePercent !== 50)) throw new Error("Queue frontier needs the original half-lot fit");
  const months = matureQueuePlans(rows, from, protocol.waitSessions);
  const policies = { earliest: () => 0, direction, ...challengers, fixedOne: () => 1, fixedFive: () => 5 };
  const names = Object.keys(policies), uncapped = rows.map((row) => ({ ...row, headroom: Infinity }));
  const comparePairs = names.filter((key) => key !== "earliest").map((key) => [key, "earliest"]);
  const build = (budgetCents, block, priceFrontier = false) => {
    const start = block[0].start, { markIndex, next } = block.at(-1);
    const first = rows.findIndex(({ date }) => date >= start);
    const mark = rows[markIndex], fee = 1 + protocol.purchaseFeeBps / 10000;
    const regularAtMark = rows.slice(first, markIndex + 1).reduce((total, row) =>
      total + (row.grossCents - row.headroom) / fee / row.nav * mark.nav, 0);
    const existingAtMark = 24 * protocol.ordinaryCents / rows[first].nav * mark.nav;
    const setups = PAYDAYS.map((day, j) => {
      const deposits = block.map((month) => month.deposits[j]);
      if (new Set(deposits.map(({ index }) => index)).size !== deposits.length) throw new Error("Monthly queue deposits must be distinct");
      const lags = Object.fromEntries(names.map((key) => [key, deposits.map(({ index }) => policies[key](rows.slice(index, index + 5)))]));
      const run = (basis, reservePercent) => replaySouthernSharedQueue({ rows: basis.slice(0, markIndex + 1), deposits, budgetCents,
        protocol: { ...protocol, reservePercent },
        policies: names, resolveLag: (key, i) => lags[key][i], comparePairs });
      const runBoth = (tail) => ({ dated: run(rows, tail), unlimitedExtra: run(uncapped, tail) });
      const runs = runBoth(protocol.reservePercent);
      const cancelOne = includeCancelOne && block === months ? Object.fromEntries(Object.keys(challengers).map((key) => {
        const attempts = deposits.flatMap(({ date }, i) => lags[key][i] > 0 ? [{
          date, outcome: replaySouthernSharedQueue({ rows: rows.slice(0, markIndex + 1), deposits, budgetCents, protocol,
            policies: ["earliest", key], resolveLag: (policy, j) => policy === key && i !== j ? lags[key][j] : 0 })
        }] : []);
        const matched = attempts.filter(({ outcome }) => outcome.fullyMatched);
        const worst = matched.length && matched.length === attempts.length ? matched.reduce((a, b) =>
          b.outcome.policies[key].queuedEdgePercent < a.outcome.policies[key].queuedEdgePercent ? b : a) : null;
        const waits = deposits.flatMap(({ date }, i) => lags[key][i] ? [{ date, lag: lags[key][i] }] : []);
        return [key, { waits, testedWaits: attempts.length, matched: matched.length, worstCanceledDate: worst?.date ?? null,
          edgeWithoutBestWaitPercent: worst?.outcome.policies[key].queuedEdgePercent ?? null }];
      })) : null;
      const frontier = (basis, key) => queueReleaseFrontier(basis.slice(0, markIndex + 1), deposits, budgetCents,
        protocol, lags.fixedFit, runs[key].policies, frontierDepthAt);
      return { day, lags, runs, cancelOne, ...(priceFrontier ? { frontier: { dated: frontier(rows, "dated"),
        unlimitedExtra: frontier(uncapped, "unlimitedExtra") } } : {}), ...(includeTailSensitivity ? { sensitivity: Object.fromEntries(TAILS.map((tail) =>
        [tail, tail === protocol.reservePercent ? runs : runBoth(tail)])) } : {}) };
    });
    const matched = (runs) => Object.values(runs).every((run) =>
      run.fullyMatched && run.principalCents === block.length * budgetCents && run.mark === mark.date);
    const fullyMatched = setups.every(({ runs }) => matched(runs));
    const sensitivityMatched = includeTailSensitivity && setups.every(({ runs, sensitivity }) =>
      Object.values(sensitivity).every((other) => {
        for (const basis of ["dated", "unlimitedExtra"]) {
          if (other[basis].policies.earliest.queuedValueCents !== runs[basis].policies.earliest.queuedValueCents) {
            throw new Error("Changing the tail must not change earliest execution");
          }
        }
        return matched(other);
      }));
    const sensitivity = includeTailSensitivity ? { fullyMatched: sensitivityMatched,
      byPercent: describeTailSweep(setups, names, sensitivityMatched) } : null;
    return { start, throughFundingExclusive: next, mark: mark.date, months: block.length, fullyMatched,
      paydays: Object.fromEntries(setups.map(({ day, lags, runs }) => [day,
        Object.fromEntries(Object.entries(runs).map(([basis, run]) => [basis, Object.fromEntries(names.map((key) => {
          const value = run.policies[key], reference = run.policies.earliest.queuedValueCents;
          return [key, { waits: lags[key].filter(Boolean).length, edgePercent: fullyMatched ? value.queuedEdgePercent : null,
            isolatedEdgePercent: fullyMatched ? value.isolatedEdgePercent : null, queueVsIsolationChangedDays: value.changedFillDays,
            fillDaysDifferentFromEarliest: run.fillComparisons.find(({ candidate }) => candidate === key)?.changedFillDays ?? 0,
            wholeEdgeBps: fullyMatched ? (value.queuedValueCents - reference) / (reference + regularAtMark + existingAtMark) * 10000 : null }];
        }))]))])), ...(includeCancelOne && block === months ? { cancelOneDated: Object.fromEntries(
        setups.map(({ day, cancelOne }) => [day, fullyMatched ? cancelOne : null])) } : {}),
      ...(sensitivity ? { tailSensitivity: sensitivity } : {}),
      ...(priceFrontier ? { queueFrontier: Object.fromEntries(setups.map(({ day, frontier }) => [day, frontier])) } : {}) };
  };
  const outcomes = sizes.map((budgetCents) => ({ budgetCents,
    full: months.length ? build(budgetCents, months, includeQueueFrontier) : null,
    windows: [12, 24].map((length) => {
      const observed = months.flatMap((_, i) => months[i + length - 1] ? [build(budgetCents, months.slice(i, i + length))] : []);
      let settledThrough = "";
      const disjoint = observed.filter(({ start, mark }) => {
        if (start <= settledThrough) return false;
        settledThrough = mark;
        return true;
      });
      const summary = (list) => {
        const matched = list.filter(({ fullyMatched }) => fullyMatched);
        const tailSummary = includeTailSensitivity ? summarizeTailWindows(list, names) : null;
        return { windows: list.length, matched: matched.length, dated: Object.fromEntries(PAYDAYS.map((day) => [day,
          Object.fromEntries(names.map((key) => {
            const edges = matched.map((window) => window.paydays[day].dated[key].edgePercent);
            return [key, { meanEdgePercent: mean(edges), positiveWindows: edges.filter((edge) => edge > EPS).length }];
          }))])), ...(tailSummary ? { tailSensitivity: tailSummary } : {}) };
      };
      return { months: length, rolling: summary(observed), disjoint: summary(disjoint) };
    }) }));
  return { scope: "historical_recurring_lots_with_shared_dated_capacity_no_real_orders",
    startingHoldingsOrdinaryMonths: 24, ...(includeTailSensitivity ? { tailPercentages: [0, ...TAILS] } : {}), outcomes };
}

function describeTailSweep(setups, names, matched) {
  const byPercent = {};
  for (const tail of TAILS) {
    const byDay = {};
    for (const { day, sensitivity } of setups) {
      byDay[day] = Object.fromEntries(Object.entries(sensitivity[tail]).map(([basis, { policies }]) =>
        [basis, Object.fromEntries(names.map((key) => [key, matched ? policies[key].queuedEdgePercent : null]))]));
    }
    byPercent[tail] = byDay;
  }
  return byPercent;
}

function summarizeTailWindows(windows, names) {
  const matched = windows.filter(({ tailSensitivity }) => tailSensitivity.fullyMatched);
  const byPercent = Object.fromEntries(TAILS.map((tail) => [tail, Object.fromEntries(PAYDAYS.map((day) => [day,
    Object.fromEntries(names.map((key) => {
      const edges = matched.map(({ tailSensitivity: summary }) => summary.byPercent[tail][day].dated[key]);
      return [key, { meanEdgePercent: mean(edges), positiveWindows: edges.filter((edge) => edge > EPS).length }];
    }))]))]));
  return { matched: matched.length, byPercent };
}

module.exports = { matureQueuePlans, replayPayoffQueue };
