const test = require("node:test");
const assert = require("node:assert/strict");
const { firstDayMix, fewestAdverseMisses, auditDay28Cutoff, auditDay28ArrivalSpread, worstBudgetedArrivalEdge } =
  require("../lib/top-up-day28-cutoff");

test("uniform missed-day stress blends baseline and extra units with their own denominators", () => {
  const result = firstDayMix([{ baseline: 2, excess: 0.2 }], [{ baseline: 1, excess: -0.1 }]);
  assert.ok(Math.abs(result.stress50Percent - 10 / 3) < 1e-9);
  assert.ok(Math.abs(result.zeroEdgeMissedShare - 2 / 3) < 1e-9);
  assert.equal(result.singleLateBelowEarliest, 1);
  assert.equal(result.fewestAdverseOneDayMisses, 1);
});

test("the exact adverse count allows different lag alternatives but counts each month once", () => {
  const orders = (xs) => xs.map((excess) => ({ baseline: 1, excess }));
  const original = orders([1, 1, 1]);
  assert.equal(fewestAdverseMisses(original, [orders([0, 0, 0.5])]), null);
  assert.equal(fewestAdverseMisses(original, [orders([-1, 0, 0.5]), orders([0, -1, 0.5])]), 2);
  assert.equal(fewestAdverseMisses(orders([0, 0, 0]), [original]), 0);
});

test("all access offsets grade the same complete months at a single mature mark", () => {
  const market = Array.from({ length: 600 }, (_, i) => ({
    date: new Date(Date.UTC(2019, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100 + i
  }));
  const nav = market.map(({ date }, i) => ({ date, nav: 1 + i / 1000 })).filter(({ date }) => date >= "2020-01-01");
  const options = { market, navs: [nav, nav], from: "2020-01-01", through: "2020-06-25", payday: 28, thresholdBps: 100 };
  const result = auditDay28Cutoff(options);
  assert.deepEqual(result.fundingMonths, ["2020-01", "2020-02", "2020-03", "2020-04"]);
  assert.equal(result.mark, "2020-05-27");
  assert.deepEqual(result.byFund[0], result.byFund[1]);
  assert.ok(result.byFund[0].steady.every(({ edgeVsSameAccessEarliestPercent }) => edgeVsSameAccessEarliestPercent < 0));
  assert.throws(() => auditDay28Cutoff({ ...options, navs: [nav, nav.slice(1)] }), /same dealing dates/);
  const spread = auditDay28ArrivalSpread(options);
  assert.deepEqual(spread.fundingMonths, result.fundingMonths);
  assert.equal(spread.mark, result.mark);
  assert.deepEqual(spread.byFund[0], spread.byFund[1]);
  for (const { missedDealingDays, edgeVsSameAccessEarliestPercent } of result.byFund[0].steady) {
    assert.equal(spread.byFund[0][0].steady[missedDealingDays], edgeVsSameAccessEarliestPercent);
  }
  assert.ok(spread.byFund[0][10].steady[-2] < spread.byFund[0][0].steady[-2]);
});

test("budgeted arrival losses match exhaustive schedules even with differing baseline units", () => {
  const schedules = [
    [[9, 0.5], [7, -1], [4, 0.7]],
    [[2, -0.4], [8, -1.1], [1, 0.8]],
    [[10, 0.1], [2, -0.7], [6, -0.2]]
  ].map((rows) => rows.map(([baseline, excess]) => ({ baseline, excess })));
  const brute = (budget) => {
    const edges = [];
    for (const first of [0, 1, 2]) for (const second of [0, 1, 2]) for (const third of [0, 1, 2]) {
      const choices = [first, second, third];
      if (choices.filter(Boolean).length > budget) continue;
      const rows = choices.map((choice, i) => schedules[choice][i]);
      edges.push(100 * rows.reduce((sum, row) => sum + row.excess, 0) / rows.reduce((sum, row) => sum + row.baseline, 0));
    }
    return Math.min(...edges);
  };
  for (const budget of [0, 1, 2, 3, 4]) {
    assert.ok(Math.abs(worstBudgetedArrivalEdge(schedules[0], schedules.slice(1), budget) - brute(budget)) < 1e-10);
  }
});
