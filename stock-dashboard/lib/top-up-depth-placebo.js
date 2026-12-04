const { fillTrace } = require("./top-up-burst-study");

const sum = (xs) => xs.reduce((total, x) => total + x, 0);
const fillDays = ({ amounts }) => sum(amounts.map((amount, i) => amount * i));
const SCOPE = "hindsight_within_year_parent_lag_and_same_cash_cent_days";

function matchingArrangements(lots, lags) {
  const counts = Array.from({ length: lots[0].values.length }, (_, lag) => lags.filter((n) => n === lag).length);
  const target = sum(lots.map(({ cash }, i) => cash[lags[i]]));
  const memo = new Map();
  const search = (i, remaining) => {
    if (remaining < 0) return null;
    if (i === lots.length) return remaining === 0 ? { count: 1n, mean: 0, min: 0, max: 0 } : null;
    const key = `${counts.join(",")}:${remaining}`;
    if (memo.has(key)) return memo.get(key);
    const { cash, values } = lots[i];
    let result = null;
    for (let lag = 0; lag < counts.length; lag++) {
      if (!counts[lag]) continue;
      counts[lag]--;
      const next = search(i + 1, remaining - cash[lag]);
      counts[lag]++;
      if (!next) continue;
      const mean = next.mean + values[lag], min = next.min + values[lag], max = next.max + values[lag];
      if (result) {
        const total = result.count + next.count;
        result.mean += (mean - result.mean) * (Number(next.count) / Number(total));
        result.count = total;
        result.min = Math.min(result.min, min);
        result.max = Math.max(result.max, max);
      } else {
        result = { count: next.count, mean, min, max };
      }
    }
    memo.set(key, result);
    return result;
  };
  return search(0, target);
}

function depthTimingPlacebo({ plan, lots, baseline, augmented, protocol }) {
  if (baseline.every((lag, i) => lag === augmented[i])) return { scope: SCOPE, status: "no_changed_releases" };
  const indices = plan.flatMap(({ deposit }, i) => deposit ? [i] : []);
  const groups = new Map();
  let observedCash = 0;
  for (const [i, start] of indices.entries()) {
    const block = plan.slice(start, indices[i + 1]).map((row, j) => ({ ...row, i: j }));
    const { values } = lots[i];
    const cash = values.map((_, lag) => {
      const trace = fillTrace(block, protocol.budgetCents, protocol, [lag]);
      if (trace.invested !== protocol.budgetCents) throw new Error("Placebo needs cash fills to finish before the next lot");
      return fillDays(trace);
    });
    const group = `${block[0].date.slice(0, 4)}:${baseline[i]}`;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push({ values, cash, lag: augmented[i] });
    observedCash += cash[augmented[i]];
  }
  const trace = fillTrace(plan, protocol.budgetCents, protocol, augmented);
  const full = indices.length * protocol.budgetCents;
  if (trace.invested !== full || fillDays(trace) - sum(indices) * protocol.budgetCents !== observedCash) {
    throw new Error("Cash-day placebo must reconcile observed fills to the shared queue");
  }
  // In this replay every candidate lot finishes before the next; matched groups compose without quota overlap.
  const distribution = [...groups.values()].map((group) => matchingArrangements(group, group.map(({ lag }) => lag)));
  const count = distribution.reduce((p, row) => p * row.count, 1n);
  const info = { scope: SCOPE, matchingAlternatives: (count - 1n).toString(),
    permutableGroups: distribution.filter(({ count }) => count > 1n).length,
    cashWeightedDealingDays: observedCash / full };
  if (count === 1n) return { ...info, status: "no_distinct_matched_calendar" };
  const earliest = sum(lots.map(({ values }) => values[0]));
  const edge = (value) => (value / earliest - 1) * 100;
  const mean = sum(distribution.map((row) => row.mean));
  const observedMinusAll = (trace.markedFundCents - mean) / earliest * 100;
  const observedMinusAlternatives = observedMinusAll * (1 + 1 / Number(count - 1n));
  return { ...info, status: "priced", placeboMeanEdgeVsEarliestPercent: edge(trace.markedFundCents) - observedMinusAlternatives,
    observedMinusPlaceboMeanPoints: observedMinusAlternatives,
    minIncludingObservedPercent: edge(sum(distribution.map((row) => row.min))),
    maxIncludingObservedPercent: edge(sum(distribution.map((row) => row.max))) };
}

module.exports = { depthTimingPlacebo, matchingArrangements };
