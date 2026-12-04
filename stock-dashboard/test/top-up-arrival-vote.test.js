const test = require("node:test");
const assert = require("node:assert/strict");
const { agreedLag, auditArrivalVote } = require("../lib/top-up-arrival-vote");
const { cutoffCostBasis } = require("../lib/top-up-cutoff-friction");
const { worstWitness, checkWitnessPrice } = require("../lib/top-up-shared-cutoff-bound");

test("an arrival vote requires both a real wait and a unique agreed lag", () => {
  assert.equal(agreedLag([1, 1, 3, 3], 2), 0);
  assert.equal(agreedLag([0, 0, 0, 0], 2), 0);
  assert.equal(agreedLag([0, 0, 3, 3], 2), 3);
  assert.equal(agreedLag([0, 0, 3, 3], 3), 0);
  assert.equal(agreedLag([0, 1, 1, 1], 3), 1);
  assert.throws(() => agreedLag([0, -1], 2), /nonnegative integer/);
});

test("earlier agreement is selected without holdout outcomes and reprices the full mixed queue", () => {
  const names = ["gross:arrival", "net:arrival", "units:arrival", "direction:directionZero"];
  const protocol = { reservePercent: 50, purchaseFeeBps: 0 }, lot = 10000;
  const months = ["2020-01", "2020-02", "2020-03"];
  const receipts = months.map((month, i) => ({ nominal: month + "-01", index: i * 3 }));
  const panel = (id, navs) => {
    const capacity = months.flatMap((month) => navs.map((nav, j) =>
      ({ date: month + "-0" + (j + 1), nav, headroom: lot, minOrderCents: 100 })));
    const delays = [0, 1].map(() => Object.fromEntries(names.map((name) => [name, months.map(() => 1)])));
    const lanes = receipts.map(({ index }) => [0, 1].map((offset) => {
      const plan = capacity.slice(index + offset, index + 3).map((row, i) => ({ ...row, i, deposit: !i }));
      const { weight, grossPayoff, movedPayoff } = cutoffCostBasis(plan, lot, protocol, [1]);
      return { weight, payoff: Object.fromEntries(names.map((name) => [name, grossPayoff - movedPayoff * 10 / 10010])) };
    }));
    return { id, months, lanes, execution: { capacity, receipts, delays, costs: () => protocol } };
  };
  const early = panel("transfer:synthetic", [100, 90, 80]), holdout = panel("southern:synthetic", [100, 110, 120]);
  const report = auditArrivalVote([early, holdout], lot, { worstWitness, checkWitnessPrice });
  assert.equal(report.frozenEarlierChoice.required, 2);
  assert.ok(report.frozenEarlierChoice.southern.oneSharedSkip.edgePercent < 0);
  assert.ok(report.candidates[2].earlier.oneSharedSkip.edgePercent > 0);
  assert.equal(report.candidates[2].agreementEvidence[1].byAccess[1].losses, 3);
});
