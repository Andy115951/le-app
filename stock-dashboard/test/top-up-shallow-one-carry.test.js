const assert = require("node:assert/strict");
const test = require("node:test");
const { scoreShallowOneHorizon } = require("../lib/qdii-southern-shallow-one-forward");
const { priceShallowCarryLane } = require("../lib/top-up-shallow-one-carry");

const model = { reservePercent: 50, purchaseFeeBps: 0, budgetCents: 4000 };
const protocol = { tailWait: 22, drawdownPercent: 1, fixedControls: [0, 1, 2, 3, 22], minEdgePercent: 0.05 };
const days = Array.from({ length: 55 }, (_, i) => ({ date: new Date(Date.UTC(2031, 0, i + 1)).toISOString().slice(0, 10),
  nav: 100, depth: i === 2 ? 1 : 0, headroom: Infinity, minOrderCents: 100 }));
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6);
const expected = (rate) => 50 * ((1 + rate / 100) ** (2 / 365) - 1) * (1 + rate / 100) ** (52 / 365);
const score = (rows) => scoreShallowOneHorizon(rows, "2031-01-01", model, 1).paydays[1];

test("only unsettled principal earns interest, and controls receive it too", () => {
  const priorScore = score(days);
  const run = priceShallowCarryLane({ days, deposits: [{ index: 0 }], model, protocol, priorScore,
    proxyClock: (start, end) => 1.06 ** ((Date.parse(end) - Date.parse(start)) / 86_400_000 / 365) - 1 });
  assert.equal(run.flat[0].versusEarliestPercent, 0);
  near(run.flat[6].versusEarliestPercent, expected(6));
  near(run.proxy.versusEarliestPercent, expected(6));
  assert.ok(run.flat[6].versusBestFixedWaitPercent < 0);
  assert.equal(run.requiredForHurdle.status, "estimated");
  near(expected(run.requiredForHurdle.annualPercent), protocol.minEdgePercent);
});

test("cap-induced baseline cash prevents a monotone solve at the return hurdle", () => {
  const capped = days.map((row, i) => ({ ...row, headroom: i === 0 ? 1000 : Infinity }));
  const priorScore = score(capped);
  const args = { days: capped, deposits: [{ index: 0 }], model, protocol, priorScore };
  assert.equal(priceShallowCarryLane(args).requiredForHurdle.status, "not_monotonic_under_cash_paths");
  assert.throws(() => priceShallowCarryLane({ ...args, priorScore: { ...priorScore, versusEarliestPercent: 1 } }),
    /zero-interest carry/i);
});
