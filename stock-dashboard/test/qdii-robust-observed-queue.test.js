const assert = require("node:assert/strict");
const test = require("node:test");
const { buildObservedPolicy } = require("../lib/qdii-robust-observed-queue");
const { compareRobustFirstOrder } = require("../lib/qdii-robust-first-order");

const day = (headroomCents, minOrderCents) => ({ headroomCents, minOrderCents });

test("the same observable prefix must share one decision even if different futures favor different orders", () => {
  const next = day(8, 7);
  const input = { budgetCents: 11, today: day(10, 8), scenarios: [[next, day(13, 8)], [next, day(4, 2)]] };
  assert.equal(compareRobustFirstOrder(input).optimal.worstCaseCents, 11);
  assert.equal(compareRobustFirstOrder(input).optimal.firstOrderCents, 0);
  assert.deepEqual(buildObservedPolicy(input).optimal, { firstOrderCents: 10, worstCaseCents: 10, terminalByScenarioCents: [10, 10] });
});

function enumeratePolicy(today, paths, budget, spent = 0) {
  const children = new Map();
  for (const [first, ...tail] of paths) {
    if (!first) continue;
    const key = `${first.headroomCents}:${first.minOrderCents}`;
    if (!children.has(key)) children.set(key, { first, tails: [] });
    children.get(key).tails.push(tail);
  }
  const cap = Math.min(budget - spent, today.headroomCents);
  let best = { firstOrderCents: 0, worstCaseCents: -1 };
  for (let order = 0; order <= cap; order++) {
    if (order && order < today.minOrderCents) continue;
    const updated = spent + order;
    const worst = children.size ? Math.min(...[...children.values()].map(({ first, tails }) =>
      enumeratePolicy(first, tails, budget, updated).worstCaseCents)) : updated;
    if (worst >= best.worstCaseCents) best = { firstOrderCents: order, worstCaseCents: worst };
  }
  return best;
}

test("observed interval solution agrees with exhaustively enumerated policies at common prefixes", () => {
  let seed = 570;
  const random = (n) => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) >>> 12) % n;
  const sample = () => day(random(12), random(9) + 1);
  for (let i = 0; i < 100; i++) {
    const today = sample(), budget = random(20);
    const common = i % 2 === 0 ? today : sample();
    const scenarios = [[common, sample(), sample()], [{ ...common }, sample(), sample()], [sample(), sample(), sample()]];
    const actual = buildObservedPolicy({ today, scenarios, budgetCents: budget });
    const { terminalByScenarioCents, ...verified } = actual.optimal;
    assert.deepEqual(verified, enumeratePolicy(today, scenarios, budget));
    assert.ok(terminalByScenarioCents.every((v) => v <= budget));
    const optimistic = compareRobustFirstOrder({ today, scenarios, budgetCents: budget });
    assert.ok(verified.worstCaseCents <= optimistic.optimal.worstCaseCents);
  }
});

test("the no-future-capacity branch prevents sacrificing today's deployable cash", () => {
  const input = { budgetCents: 1300, today: day(1000, 500), scenarios: [[day(1000, 500)], [day(0, 500)]] };
  const result = buildObservedPolicy(input);
  assert.equal(result.optimal.firstOrderCents, 1000);
  assert.equal(result.optimal.worstCaseCents, 1000);
  assert.equal(result.remainderGuard.worstCaseCents, 800);
  assert.equal(buildObservedPolicy({ ...input, scenarios: [[]] }).optimal.worstCaseCents, 1000);
});
