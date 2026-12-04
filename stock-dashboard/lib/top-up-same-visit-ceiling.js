const { fillTrace } = require("./top-up-burst-study");
const { bestDelayedFills } = require("./top-up-review-stage-delay-bound");

const DELAYS = [1, 5], VISIT_COSTS = [0, 10], MISS = 0.25, PREMIUM_BPS = 10, EPS = 1e-8;

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

function solveSameVisit(rows, baseline, delay, premiumBps, { extraVisitCostCents = null } = {}) {
  if (!rows.length || rows.length !== baseline.length) throw new Error("Need the original order on every dealing day");
  let quantum = 0;
  for (const [i, { headroom, minOrderCents: minimum }] of rows.entries()) {
    const amount = baseline[i];
    if (![amount, headroom, minimum].every((v) => Number.isSafeInteger(v) && v >= 0)) {
      throw new Error("Same-visit ceiling requires integer dated quotas and orders");
    }
    if (amount > 0 || extraVisitCostCents !== null) quantum = gcd(gcd(gcd(quantum, amount), headroom), minimum);
  }
  quantum ||= 1;
  // Fixed purchase dates give linear lower bounds. Integral flow in scaled units preserves the exact optimum.
  const scaled = rows.map(({ headroom, minOrderCents, nav }, i) => baseline[i] || extraVisitCostCents !== null ?
    { headroom: headroom / quantum, minOrderCents: minOrderCents / quantum, nav } : { headroom: 0, minOrderCents: 1, nav });
  const result = bestDelayedFills(scaled, baseline.map((value) => value / quantum), delay, premiumBps, { sameFillDates: true,
    extraVisitCostCents: extraVisitCostCents === null ? null : extraVisitCostCents / quantum });
  return { ...result, amounts: result.amounts.map((value) => value * quantum), quantumCents: quantum };
}

function startSameVisitCeiling(monthCount, { includeOneExtraVisit = false, delays = DELAYS, visitCosts = VISIT_COSTS } = {}) {
  if (!Number.isInteger(monthCount) || monthCount < 1 || monthCount > 12) throw new Error("Need one to twelve mature months");
  if (!delays.length || delays.some((v, i) => !DELAYS.includes(v) || i && v <= delays[i - 1]) ||
      !visitCosts.length || visitCosts.some((v, i) => !VISIT_COSTS.includes(v) || i && v <= visitCosts[i - 1])) {
    throw new Error("Use ascending subsets of the supported delay and visit-cost scenarios");
  }
  const paths = new Map();
  return {
    add(mask, plan, lot, protocol) {
      const total = 2 ** monthCount;
      if (!Number.isInteger(mask) || mask < 0 || mask >= total || paths.has(mask)) throw new Error("Need each distinct cutoff path");
      const baseline = fillTrace(plan, lot, protocol);
      if (baseline.invested !== lot * monthCount) { paths.set(mask, null); return; }
      const misses = mask.toString(2).replace(/0/g, "").length;
      const weight = baseline.markedFundCents * MISS ** misses * (1 - MISS) ** (monthCount - misses);
      const bounds = delays.map((delay) => {
        const row = solveSameVisit(plan, baseline.amounts, delay, PREMIUM_BPS);
        const extra = includeOneExtraVisit ? visitCosts.map((fee) => {
          const option = solveSameVisit(plan, baseline.amounts, delay, PREMIUM_BPS, { extraVisitCostCents: fee });
          if (option.edgePercent < row.edgePercent - EPS) throw new Error("An optional new visit cannot invalidate the baseline date set");
          const added = option.amounts.findIndex((n, i) => n > 0 && baseline.amounts[i] === 0);
          if (option.extraVisitUsed !== (added >= 0)) throw new Error("Extra-visit witness must match the optimized date set");
          return { edgePercent: option.edgePercent, used: option.extraVisitUsed,
            addedMonth: added >= 0 ? plan[added].date.slice(0, 7) : null };
        }) : null;
        if (extra?.some((option, i) => i && option.edgePercent > extra[i - 1].edgePercent + EPS)) {
          throw new Error("A higher fixed cost cannot raise the optimum");
        }
        return { edgePercent: row.edgePercent, changedDates: row.amounts.filter((n, i) => n !== baseline.amounts[i]).length, extra };
      });
      if (bounds.some((item, i) => i && bounds[i - 1].edgePercent > item.edgePercent + EPS)) {
        throw new Error("Longer delay must include every shorter plan");
      }
      paths.set(mask, { weight, bounds });
    },
    report() {
      if (paths.size !== 2 ** monthCount) throw new Error("Do not score incomplete path enumeration");
      const covered = [...paths.values()].filter(Boolean);
      const denom = covered.reduce((sum, row) => sum + row.weight, 0);
      const expected = (value) => covered.length === paths.size ?
        covered.reduce((sum, row) => sum + value(row) * row.weight, 0) / denom : null;
      return { scope: "perfect_future_same_purchase_dates_not_executable", paths: paths.size, covered: covered.length,
        movedFillPremiumBps: PREMIUM_BPS, hypotheticalIndependentInitialMissProbability: MISS,
        byMaxDelay: Object.fromEntries(delays.map((delay, index) => {
          const edges = covered.map(({ bounds }) => bounds[index].edgePercent);
          return [delay, { positivePaths: edges.filter((n) => n > EPS).length,
            maxChangedPurchaseDates: covered.length ? Math.max(...covered.map(({ bounds }) => bounds[index].changedDates)) : null,
            minMaxPossibleEdgePercent: covered.length ? [Math.min(...edges), Math.max(...edges)] : null,
            weightedPossibleEdgePercent: expected(({ bounds }) => bounds[index].edgePercent),
            ...(includeOneExtraVisit ? { withOneAdditionalVisit: Object.fromEntries(visitCosts.map((fee, j) => {
              const options = covered.map(({ bounds }) => bounds[index].extra[j]);
              const newVisitByMonth = {};
              for (const { addedMonth } of options) if (addedMonth) {
                newVisitByMonth[addedMonth] = (newVisitByMonth[addedMonth] ?? 0) + 1;
              }
              return [fee, { usedPaths: options.filter(({ used }) => used).length,
                newVisitByMonth,
                maximumEdgePercent: options.length ? Math.max(...options.map(({ edgePercent }) => edgePercent)) : null,
                weightedEdgePercent: expected(({ bounds }) => bounds[index].extra[j].edgePercent),
                weightedIncrementalEdgePoints: expected(({ bounds }) =>
                  bounds[index].extra[j].edgePercent - bounds[index].edgePercent) }];
            })) } : {}) }];
        })) };
    }
  };
}

module.exports = { solveSameVisit, startSameVisitCeiling };
