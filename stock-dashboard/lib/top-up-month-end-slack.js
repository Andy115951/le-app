const { priceVariableReceipts } = require("./top-up-variable-receipt-audit");

const MISS = 0.25, EPS = 1e-8;
const POLICIES = ["residualSignal", "grossSignal", "residualBlind", "grossBlind"];

function slackTails(arrivals, lot, reservePercent, lags) {
  const maxShift = Math.floor(lot * reservePercent / 100);
  return Object.fromEntries(POLICIES.map((key) => [key, arrivals.map(({ available, minimum, pendingBefore, gross }, i) => {
    if ((key.endsWith("Signal") && !lags[i]) || pendingBefore > 0 || available < minimum || available >= lot) return 0;
    const remaining = lot - available;
    const tomorrowProxy = key.startsWith("residual") ? available : gross;
    if (remaining < minimum || !Number.isSafeInteger(tomorrowProxy) || tomorrowProxy <= remaining) return 0;
    const shift = Math.min(maxShift, available - minimum, tomorrowProxy - remaining);
    // The overnight tail also contains the amount the quota would have queued anyway.
    return shift > 0 ? remaining + shift : 0;
  })]));
}

function startSlackAudit(monthCount) {
  if (!Number.isInteger(monthCount) || monthCount < 1 || monthCount > 12) {
    throw new Error("Use one to twelve mature receipts for same-visit testing");
  }
  const paths = Object.fromEntries(POLICIES.map((key) => [key, []]));
  return {
    add(mask, plan, lot, protocol, lags, arrivals) {
      if (!Number.isInteger(mask) || mask < 0 || mask >= 2 ** monthCount ||
          lags.length !== monthCount || arrivals.length !== monthCount) throw new Error("Need each original receipt and cutoff");
      const p = mask.toString(2).replace(/0/g, "").length;
      const weight = MISS ** p * (1 - MISS) ** (monthCount - p);
      const amounts = Array(lags.length).fill(lot);
      for (const [key, tails] of Object.entries(slackTails(arrivals, lot, protocol.reservePercent, lags))) {
        const plannedLags = tails.map((tail) => Number(tail > 0));
        const result = priceVariableReceipts(plan, amounts, protocol, plannedLags, { tails, fills: true });
        paths[key].push({ weight, result, mask, active: plannedLags.filter(Boolean).length,
          largestShiftCents: Math.max(...tails.map((tail, i) => tail ? tail - (lot - arrivals[i].available) : 0)) });
      }
    },
    report() {
      const expected = 2 ** monthCount;
      return Object.fromEntries(Object.entries(paths).map(([key, rows]) => {
        if (rows.length !== expected || new Set(rows.map(({ mask }) => mask)).size !== expected) {
          throw new Error("Headroom stress requires all distinct initial cutoff paths");
        }
        const covered = rows.filter(({ result }) => result);
        const comparable = covered.length === expected;
        const range = (values) => values.length ? [Math.min(...values), Math.max(...values)] : null;
        const weightOf = (row) => row.weight * row.result.baselineUnits;
        const denominator = covered.reduce((total, row) => total + weightOf(row), 0);
        const weightedNetPercent = comparable ? covered.reduce((total, row) =>
          total + weightOf(row) * row.result.netPercent, 0) / denominator : null;
        return [key, { paths: expected, fullyCoveredPaths: covered.length, activeWaitRange: range(rows.map(({ active }) => active)),
          largestShiftCents: Math.max(...rows.map(({ largestShiftCents }) => largestShiftCents)),
          pathsWithChangedFills: covered.filter(({ result }) => result.changedAmountDates > 0).length,
          pathsWithNewFillDate: covered.filter(({ result }) => result.newDates > 0).length,
          pathsLosingAFillDate: covered.filter(({ result }) => result.lostDates > 0).length,
          negativePaths: covered.filter(({ result }) => result.netPercent < -EPS).length, weightedNetPercent,
          netPercentRange: comparable ? range(covered.map(({ result }) => result.netPercent)) : null }];
      }));
    }
  };
}

module.exports = { slackTails, startSlackAudit };
