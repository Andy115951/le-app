const { validateScenarioInput, intersect, maxFeasible } = require("./qdii-robust-first-order");
const { joinIntervals, MAX_INTERVALS, remainderGuardOrder } = require("./qdii-minimum-queue");

const keyFor = ({ headroomCents, minOrderCents }) => `${headroomCents}:${minOrderCents}`;
const newNode = (day) => ({ day, children: new Map() });
const contains = (ranges, value) => ranges.some(([lo, hi]) => lo <= value && value <= hi);
const complexityLimit = Symbol("complexity_limit");

function scenarioTree(today, scenarios) {
  const root = newNode(today);
  for (const path of scenarios) {
    let node = root;
    for (const day of path) {
      const key = keyFor(day);
      if (!node.children.has(key)) node.children.set(key, newNode(day));
      node = node.children.get(key);
    }
  }
  return root;
}

function observedRanges(root, budget, target) {
  const decisions = new Map();
  const visit = (node) => {
    const { day, children } = node;
    const { minOrderCents: minimum, headroomCents: capacity } = day;
    // A commitment today must leave a feasible state in every observable branch tomorrow.
    const after = children.size ? [...children.values()].reduce((available, child) => intersect(available, visit(child)), [[0, budget]]) :
      [[target, budget]];
    if (after.length > MAX_INTERVALS) throw complexityLimit;
    const shifted = capacity >= minimum ? after.flatMap(([lo, hi]) => hi < minimum ? [] :
      [[Math.max(0, lo - capacity), hi - minimum]]) : [];
    const before = joinIntervals([...after, ...shifted]);
    if (before.length > MAX_INTERVALS) throw complexityLimit;
    decisions.set(node, { after });
    return before;
  };
  visit(root);
  return decisions;
}

function possibleAfter(day, spent, budget, after) {
  const remaining = budget - spent;
  const cap = Math.min(remaining, day.headroomCents), min = day.minOrderCents;
  return intersect(after, [[spent, spent], ...(cap >= min ? [[spent + min, spent + cap]] : [])]);
}

function buildObservedPolicy({ budgetCents: budget, today, scenarios }) {
  validateScenarioInput({ budgetCents: budget, today, scenarios });
  const tree = scenarioTree(today, scenarios);
  const maxFirst = (target) => possibleAfter(today, 0, budget, observedRanges(tree, budget, target).get(tree).after).at(-1)?.[1];
  const score = (policy) => {
    const firstOrderCents = policy(tree, 0);
    const terminalByScenarioCents = scenarios.map((future) => {
      let node = tree, invested = firstOrderCents;
      for (const day of future) {
        node = node.children.get(keyFor(day));
        invested += policy(node, invested);
      }
      return invested;
    });
    return { firstOrderCents, worstCaseCents: Math.min(...terminalByScenarioCents), terminalByScenarioCents };
  };
  try {
    const target = maxFeasible(budget, (value) => maxFirst(value) !== undefined);
    const bestChoices = observedRanges(tree, budget, target);
    const optimal = score((node, spent) => {
      const next = possibleAfter(node.day, spent, budget, bestChoices.get(node).after).at(-1)?.[1];
      if (next === undefined) throw new Error("Observed policy left its verified feasible states");
      return next - spent;
    });
    const greedy = score(({ day }, spent) => {
      const size = Math.min(budget - spent, day.headroomCents);
      return size >= day.minOrderCents ? size : 0;
    });
    const remainderGuard = score(({ day }, spent) => remainderGuardOrder(budget - spent, day.headroomCents, day.minOrderCents));
    if (optimal.worstCaseCents !== target || target < Math.max(greedy.worstCaseCents, remainderGuard.worstCaseCents)) {
      throw new Error("Observed policy did not reconcile to the guaranteed target");
    }
    return { status: "modeled", scope: "exact_within_capacity_scenarios_observe_each_day_before_acting",
      optimal, greedy, remainderGuard };
  } catch (error) {
    if (error !== complexityLimit) throw error;
    return { status: "complexity_limit" };
  }
}

module.exports = { buildObservedPolicy };
