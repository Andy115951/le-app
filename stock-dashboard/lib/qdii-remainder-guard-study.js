const { compareOrderMinimums, remainderGuardOrder } = require("./qdii-minimum-queue");
const { configureCapacity, makeAnnouncedSessions } = require("./qdii-southern-terms-replay");
const { compareRobustFirstOrder } = require("./qdii-robust-first-order");
const { buildObservedPolicy } = require("./qdii-robust-observed-queue");

const WINDOW = 6;
const BUDGETS = [4000, 20050, 80000, 80050];
const mean = (values) => values.length ? values.reduce((total, n) => total + n, 0) / values.length : null;

function compareOneWindow(rows, budget, purchaseFeeBps) {
  const walk = (guard) => {
    let remaining = budget, units = 0, cashDays = 0;
    const orders = [];
    for (const [i, { date, headroom, minOrderCents, nav }] of rows.entries()) {
      const amountCents = guard ? remainderGuardOrder(remaining, headroom, minOrderCents) : Math.min(remaining, headroom);
      if (amountCents >= minOrderCents) {
        remaining -= amountCents;
        units += amountCents / (1 + purchaseFeeBps / 10000) / nav;
        orders.push({ date, amountCents });
      }
      if (i + 1 < rows.length) cashDays += remaining;
    }
    return { plannedCents: budget - remaining, markValue: units * rows.at(-1).nav + remaining,
      cashDays: cashDays / budget, orders };
  };
  const greedy = walk(false), guard = walk(true);
  const hindsight = compareOrderMinimums(rows.map(({ date, headroom, minOrderCents }) =>
    ({ date, headroomCents: headroom, minOrderCents, status: headroom >= minOrderCents ? "eligible" : "insufficient_quota" })), budget, greedy);
  if (hindsight.plannedCents === null || guard.plannedCents > hindsight.plannedCents) throw new Error("Both online policies must fit the hindsight deployment bound");
  const matched = [greedy, guard].every(({ plannedCents }) => plannedCents === budget);
  return { greedy: greedy.plannedCents, guard: guard.plannedCents, hindsight: hindsight.plannedCents,
    changed: JSON.stringify(greedy.orders) !== JSON.stringify(guard.orders),
    matchedNavEdgePercent: matched ? (guard.markValue / greedy.markValue - 1) * 100 : null,
    matchedCashDaysChange: matched ? guard.cashDays - greedy.cashDays : null };
}

function robustWindowSummary(windows, budgetCents, wipeFuture) {
  const comparisons = windows.map((rows) => {
    const [today, ...future] = rows.map(({ headroom, minOrderCents }) => ({ headroomCents: headroom, minOrderCents }));
    const drop = (day) => ({ ...day, headroomCents: 0 });
    const scenarios = [future, ...future.map((_, i) => future.map((d, j) => i === j ? drop(d) : d)),
      ...(wipeFuture ? [future.map(drop)] : [])];
    const result = compareRobustFirstOrder({ budgetCents, today, scenarios });
    const observed = buildObservedPolicy({ budgetCents, today, scenarios });
    if (result.status !== "modeled" || observed.status !== "modeled") throw new Error("Robust deployment comparison exceeded exact-search limits");
    if (observed.optimal.worstCaseCents > result.optimal.worstCaseCents) throw new Error("Observed quota cannot outperform knowing the future path");
    return { ...result, observed };
  });
  const keys = ["optimal", "greedy", "remainderGuard"];
  return { windows: comparisons.length, completedInEveryScenario: Object.fromEntries(keys.map((key) =>
    [key, comparisons.filter((row) => row[key].worstCaseCents === budgetCents).length])),
    firstOrderDifferentFromGreedy: comparisons.filter((r) => r.optimal.firstOrderCents !== r.greedy.firstOrderCents).length,
    firstOrderDifferentFromRemainderGuard: comparisons.filter((r) => r.optimal.firstOrderCents !== r.remainderGuard.firstOrderCents).length,
    betterWorstCaseThanGreedy: comparisons.filter((r) => r.optimal.worstCaseCents > r.greedy.worstCaseCents).length,
    betterWorstCaseThanRemainderGuard: comparisons.filter((r) => r.optimal.worstCaseCents > r.remainderGuard.worstCaseCents).length,
    observationOnly: {
      completedInEveryScenario: Object.fromEntries(keys.map((key) =>
        [key, comparisons.filter(({ observed }) => observed[key].worstCaseCents === budgetCents).length])),
      optimisticBoundHigherWindows: comparisons.filter(({ observed, optimal }) => optimal.worstCaseCents > observed.optimal.worstCaseCents).length,
      differentFirstOrderFromOptimistic: comparisons.filter(({ observed, optimal }) => optimal.firstOrderCents !== observed.optimal.firstOrderCents).length,
      betterWorstCaseThanGreedy: comparisons.filter(({ observed }) => observed.optimal.worstCaseCents > observed.greedy.worstCaseCents).length,
      betterWorstCaseThanRemainderGuard: comparisons.filter(({ observed }) => observed.optimal.worstCaseCents > observed.remainderGuard.worstCaseCents).length
    } };
}

function buildRemainderGuardStudy({ terms, market, nav, protocol, includeCapacityUncertainty = false }) {
  const rows = configureCapacity(makeAnnouncedSessions({ terms, market, nav }), protocol, "announced");
  const windows = rows.slice(0, Math.max(0, rows.length - WINDOW + 1)).map((_, i) => rows.slice(i, i + WINDOW));
  return { scope: "historical_overlapping_operational_scenarios_not_account_orders", from: terms.from, through: terms.through,
    windowOpenDays: WINDOW, windows: windows.length, modeledOrdinaryCents: protocol.ordinaryCents,
    cases: BUDGETS.map((budget) => {
      const comparisons = windows.map((days) => compareOneWindow(days, budget, protocol.purchaseFeeBps));
      const matched = comparisons.filter(({ matchedNavEdgePercent }) => matchedNavEdgePercent !== null);
      return { budgetCents: budget, ...(includeCapacityUncertainty ? { capacityUncertainty: {
        atMostOneFutureOpenWithoutQuota: robustWindowSummary(windows, budget, false),
        includeAllFutureOpensWithoutQuota: robustWindowSummary(windows, budget, true) } } : {}),
        completed: Object.fromEntries(["greedy", "guard", "hindsight"].map((key) =>
        [key, comparisons.filter((row) => row[key] === budget).length])),
      morePrincipalWithGuard: comparisons.filter(({ greedy, guard }) => guard > greedy).length,
      lessPrincipalWithGuard: comparisons.filter(({ greedy, guard }) => guard < greedy).length,
      changedWindows: comparisons.filter(({ changed }) => changed).length,
      matchedWindows: matched.length, meanMatchedNavEdgePercent: mean(matched.map(({ matchedNavEdgePercent }) => matchedNavEdgePercent)),
      meanMatchedCashDaysChange: mean(matched.map(({ matchedCashDaysChange }) => matchedCashDaysChange)) };
    }) };
}

module.exports = { buildRemainderGuardStudy, compareOneWindow };
