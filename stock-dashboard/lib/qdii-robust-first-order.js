const { suffixReachable, remainderGuardOrder } = require("./qdii-minimum-queue");

const cents = (n) => Number.isSafeInteger(n) && n >= 0;
const goodDay = (day) => cents(day?.headroomCents) && cents(day?.minOrderCents) && day.minOrderCents > 0;
const MAX_SCENARIOS = 16;

function intersect(a, b) {
  const result = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    const [al, ah] = a[i], [bl, bh] = b[j];
    const lo = Math.max(al, bl), hi = Math.min(ah, bh);
    if (lo <= hi) result.push([lo, hi]);
    if (ah <= bh) i++;
    else j++;
  }
  return result;
}

function allowedFirst(reachable, target, budget) {
  const result = [];
  // Future intervals [lo, hi] permit a completed amount in [target, budget] if this first order falls in [target-hi, budget-lo].
  for (const [lo, hi] of reachable.toReversed()) {
    const a = Math.max(0, target - hi), b = budget - lo;
    const last = result.at(-1);
    if (last && a - last[1] <= 1) last[1] = b;
    else result.push([a, b]);
  }
  return result;
}

function validateScenarioInput({ budgetCents, today, scenarios }) {
  if (!cents(budgetCents) || !goodDay(today) || !Array.isArray(scenarios) || !scenarios.length || scenarios.length > MAX_SCENARIOS ||
      scenarios.some((days) => !Array.isArray(days) || days.length !== scenarios[0].length || days.length > 90 || !days.every(goodDay))) {
    throw new Error("Use bounded, complete capacity scenarios of equal duration and whole-cent orders");
  }
}

function maxFeasible(budgetCents, feasible) {
  let lo = 0, hi = budgetCents;
  while (lo < hi) {
    const middle = lo + Math.ceil((hi - lo) / 2);
    if (feasible(middle)) lo = middle;
    else hi = middle - 1;
  }
  return lo;
}

function compareRobustFirstOrder({ budgetCents, today, scenarios }) {
  validateScenarioInput({ budgetCents, today, scenarios });
  const size = Math.min(budgetCents, today.headroomCents);
  const maxToday = size >= today.minOrderCents ? size : 0;
  const eligible = [[0, 0], ...(maxToday ? [[today.minOrderCents, maxToday]] : [])];
  const perScenario = scenarios.map((days) => suffixReachable(days.filter((d) => d.headroomCents >= d.minOrderCents), budgetCents)?.[0]);
  if (perScenario.some((r) => !r)) return { status: "complexity_limit" };
  const common = (target) => perScenario.reduce((soFar, r) => intersect(soFar, allowedFirst(r, target, budgetCents)), eligible);
  const lo = maxFeasible(budgetCents, (target) => common(target).length);
  const first = common(lo).at(-1)[1];
  const score = (firstOrderCents) => {
    const remaining = budgetCents - firstOrderCents;
    const attainableByScenarioCents = perScenario.map((r) => firstOrderCents + Math.min(remaining, r.findLast(([a]) => a <= remaining)[1]));
    return { firstOrderCents, worstCaseCents: Math.min(...attainableByScenarioCents), attainableByScenarioCents };
  };
  const optimal = score(first);
  const greedy = score(maxToday);
  const remainderGuard = score(remainderGuardOrder(budgetCents, today.headroomCents, today.minOrderCents));
  if (optimal.worstCaseCents !== lo || optimal.worstCaseCents < Math.max(greedy.worstCaseCents, remainderGuard.worstCaseCents)) {
    throw new Error("Robust first order did not reconcile to the scenario bounds");
  }
  return { status: "modeled", scope: "fixed_first_action_with_optimistic_followup_per_hypothetical_scenario",
    scenarioCount: scenarios.length, optimal, greedy, remainderGuard };
}

module.exports = { compareRobustFirstOrder, validateScenarioInput, intersect, maxFeasible };
