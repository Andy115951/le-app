const assert = require("node:assert/strict");
const test = require("node:test");
const { compareRobustFirstOrder } = require("../lib/qdii-robust-first-order");

const day = (headroomCents, minOrderCents) => ({ headroomCents, minOrderCents });

test("a single common first action can beat both rules when future minimums differ", () => {
  const today = day(1000, 500), scenarios = [[day(650, 600)], [day(700, 650)]];
  const config = { budgetCents: 1300, today, scenarios };
  const result = compareRobustFirstOrder(config);
  assert.deepEqual(result.optimal, { firstOrderCents: 650, worstCaseCents: 1300, attainableByScenarioCents: [1300, 1300] });
  assert.equal(result.greedy.worstCaseCents, 1000);
  assert.equal(result.remainderGuard.worstCaseCents, 800);
  const dry = compareRobustFirstOrder({ ...config, scenarios: [...scenarios, [day(0, 600)]] });
  assert.deepEqual(dry.optimal, dry.greedy);
});

function enumerate({ minOrderCents, headroomCents }, cap) {
  return [0, ...Array.from({ length: Math.max(0, Math.min(cap, headroomCents) - minOrderCents + 1) }, (_, i) => minOrderCents + i)];
}

test("interval intersections and tie-break agree with whole-cent exhaustive search", () => {
  let seed = 735;
  const rand = (max) => ((seed = (1664525 * seed + 1013904223) >>> 0) % max);
  const sample = () => day(rand(15), 1 + rand(10));
  for (let i = 0; i < 150; i++) {
    const budgetCents = rand(29), today = sample();
    const scenarios = Array.from({ length: 3 }, () => Array.from({ length: 4 }, sample));
    const possible = enumerate(today, budgetCents).map((firstOrderCents) => {
      const attainableByScenarioCents = scenarios.map((days) => Math.max(...days.reduce((approximated, d) =>
        [...new Set(approximated.flatMap((spent) => enumerate(d, budgetCents - spent).map((v) => spent + v)))], [firstOrderCents])));
      return { firstOrderCents, worstCaseCents: Math.min(...attainableByScenarioCents), attainableByScenarioCents };
    });
    possible.sort((a, b) => b.worstCaseCents - a.worstCaseCents || b.firstOrderCents - a.firstOrderCents);
    const result = compareRobustFirstOrder({ today, scenarios, budgetCents });
    assert.deepEqual(result.optimal, possible[0]);
  }
});

test("missing scenario terms and exploding exact intervals fail closed", () => {
  const today = day(100, 1);
  assert.throws(() => compareRobustFirstOrder({ today, budgetCents: 100, scenarios: [[day(0, 1)], []] }), /complete/);
  assert.throws(() => compareRobustFirstOrder({ today, budgetCents: 100, scenarios: [[day(null, 1)]] }), /complete/);
  const exact = Array.from({ length: 12 }, (_, i) => day(2 ** (i + 1), 2 ** (i + 1)));
  assert.deepEqual(compareRobustFirstOrder({ today, budgetCents: 10000, scenarios: [exact] }), { status: "complexity_limit" });
});
