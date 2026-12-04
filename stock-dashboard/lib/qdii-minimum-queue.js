const MAX_INTERVALS = 2048;

function remainderGuardOrder(remainingCents, headroomCents, minOrderCents) {
  const greedy = Math.min(remainingCents, headroomCents);
  if (greedy < minOrderCents) return 0;
  const remainder = remainingCents - greedy;
  const safeOrder = remainingCents - minOrderCents;
  return remainder > 0 && remainder < minOrderCents && safeOrder >= minOrderCents ? safeOrder : greedy;
}

function joinIntervals(intervals) {
  intervals.sort(([a], [b]) => a - b);
  const result = [];
  for (const [lo, hi] of intervals) {
    const last = result.at(-1);
    if (last && lo - last[1] <= 1) last[1] = Math.max(last[1], hi);
    else result.push([lo, hi]);
  }
  return result;
}

function extendReachable(future, { minOrderCents, headroomCents }, budget) {
  // Each day permits zero or one order, with any whole cent between its minimum and its net cap.
  const shifted = future.flatMap(([lo, hi]) => lo <= budget - minOrderCents ?
    [[lo + minOrderCents, hi + Math.min(headroomCents, budget - hi)]] : []);
  return joinIntervals([...future, ...shifted]);
}

function suffixReachable(eligible, budget) {
  const suffix = Array(eligible.length + 1);
  suffix[eligible.length] = [[0, 0]];
  for (let i = eligible.length - 1; i >= 0; i--) {
    suffix[i] = extendReachable(suffix[i + 1], eligible[i], budget);
    if (suffix[i].length > MAX_INTERVALS) return null;
  }
  return suffix;
}

function frontLoad(eligible, suffix, target) {
  const orders = [];
  for (const [i, row] of eligible.entries()) {
    if (!target) break;
    let bestToday = 0;
    for (const [lo, hi] of suffix[i + 1]) {
      const maxToday = Math.min(row.headroomCents, target - lo);
      if (maxToday >= Math.max(row.minOrderCents, target - hi)) bestToday = Math.max(bestToday, maxToday);
    }
    if (bestToday) {
      orders.push({ date: row.date, basis: row.basis, amountCents: bestToday });
      target -= bestToday;
    }
  }
  if (target !== 0) throw new Error("Minimum-aware scenario did not reconcile");
  return orders;
}

function finishFastest(eligible, principal, frontLoaded) {
  if (!principal) return { status: "no_deployable_principal", lastOrderDate: null, orders: [] };
  const initialEnd = eligible.findIndex(({ date }) => date === frontLoaded.at(-1).date);
  let prefix = [[0, 0]];
  for (let i = 0; i <= initialEnd; i++) {
    prefix = extendReachable(prefix, eligible[i], principal);
    if (prefix.length > MAX_INTERVALS) return { status: "complexity_limit", lastOrderDate: null, orders: [] };
    if (prefix.at(-1)[1] !== principal) continue;
    if (i === initialEnd) return { status: "modeled", lastOrderDate: frontLoaded.at(-1).date, orders: frontLoaded };
    const earliest = eligible.slice(0, i + 1);
    const suffix = suffixReachable(earliest, principal);
    if (!suffix) return { status: "complexity_limit", lastOrderDate: null, orders: [] };
    const orders = frontLoad(earliest, suffix, principal);
    return { status: "modeled", lastOrderDate: orders.at(-1).date, orders };
  }
  throw new Error("The earliest feasible finish must be at or before the front-loaded plan's finish");
}

function compareOrderMinimums(rows, budget, greedy) {
  const blockedRow = rows.find((row) => row.status.startsWith("unknown") || row.status === "unverified_account_headroom");
  const eligible = rows.filter((row) => row.status === "eligible" && (!blockedRow || row.date < blockedRow.date));
  const suffix = suffixReachable(eligible, budget);
  if (!suffix) return { status: "complexity_limit", comparisonOnly: true, plannedCents: null, orders: [] };
  const plannedCents = suffix[0].at(-1)[1];
  const orders = frontLoad(eligible, suffix, plannedCents);
  if (plannedCents < greedy.plannedCents) throw new Error("Minimum-aware scenario did not reconcile");
  const remainingCents = budget - plannedCents;
  const finish = finishFastest(eligible, plannedCents, orders);
  return {
    status: remainingCents === 0 ? "modeled_complete" : blockedRow ? "inputs_needed" : "not_complete_in_window",
    comparisonOnly: true, plannedCents, remainingCents, additionalPlannedCents: plannedCents - greedy.plannedCents,
    completionDate: budget && remainingCents === 0 ? orders.at(-1).date : null,
    blocked: remainingCents && blockedRow ? { date: blockedRow.date, reason: blockedRow.status } : null, orders,
    fastestForSamePrincipal: { ...finish, plannedCents, completionDate: remainingCents === 0 ? finish.lastOrderDate : null }
  };
}

module.exports = { compareOrderMinimums, remainderGuardOrder, suffixReachable, joinIntervals, MAX_INTERVALS };
