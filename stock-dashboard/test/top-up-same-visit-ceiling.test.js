const test = require("node:test");
const assert = require("node:assert/strict");
const { solveSameVisit, startSameVisitCeiling } = require("../lib/top-up-same-visit-ceiling");
const { bestDelayedFills } = require("../lib/top-up-review-stage-delay-bound");

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} vs ${b}`);

function brute(rows, amounts, delay, bp, extraFee = null) {
  const sum = (xs) => xs.reduce((a, b) => a + b, 0);
  const monthly = amounts.map((_, i) => sum(amounts.slice(0, i + 1)));
  const terminal = monthly.at(-1);
  function visit(i, paid, units, used = false) {
    if (i === rows.length) return paid === terminal ? units : -Infinity;
    const { nav, headroom, minOrderCents } = rows[i];
    let best = -Infinity;
    const lower = amounts[i] ? minOrderCents : 0;
    const upper = amounts[i] || (extraFee !== null && !used) ? Math.min(headroom, monthly[i] - paid) : 0;
    for (let order = lower; order <= upper; order++) {
      if (paid + order < (monthly[i - delay] ?? 0)) continue;
      const newVisit = !amounts[i] && order > 0;
      if (newVisit && order < minOrderCents) continue;
      const withoutPremium = Math.min(order, amounts[i]), moved = order - withoutPremium;
      best = Math.max(best, visit(i + 1, paid + order,
        units + (withoutPremium + moved / (1 + bp / 10000) - (newVisit ? extraFee : 0)) / nav, used || newVisit));
    }
    return best;
  }
  return 100 * (visit(0, 0, 0) / sum(rows.map(({ nav }, i) => amounts[i] / nav)) - 1);
}

test("Exact same-date optimization matches exhaustive cent-by-cent search even after unit scaling", () => {
  let seed = 6171;
  const next = (max) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 11) % max;
  for (let sample = 0; sample < 35; sample++) {
    const rows = Array.from({ length: 5 }, () => ({ nav: (10 + next(10)) / 10,
      headroom: 2 * (1 + next(5)), minOrderCents: 2 }));
    const baseline = rows.map(({ headroom }) => 2 * next(headroom / 2 + 1));
    if (!baseline.some(Boolean)) continue;
    for (const delay of [1, 2, 5]) for (const premium of [0, 10]) {
      const actual = solveSameVisit(rows, baseline, delay, premium);
      assert.ok(actual.quantumCents >= 2);
      close(actual.edgePercent, brute(rows, baseline, delay, premium));
      assert.deepEqual(actual.amounts.map(Boolean), baseline.map(Boolean));
      const extraFee = sample % 4;
      const oneMore = solveSameVisit(rows, baseline, delay, premium, { extraVisitCostCents: extraFee });
      close(oneMore.edgePercent, brute(rows, baseline, delay, premium, extraFee));
      assert.ok(oneMore.amounts.filter((amount, i) => amount && !baseline[i]).length <= 1);
    }
  }
});

test("The existing next visit matters, and a profitable new visit remains outside this bound", () => {
  const rows = [100, 10, 60].map((nav) => ({ headroom: 1000, minOrderCents: 100, nav }));
  const baseline = [600, 0, 400];
  const next = solveSameVisit(rows, baseline, 1, 10);
  assert.deepEqual(next.amounts, baseline);
  const later = solveSameVisit(rows, baseline, 5, 10);
  assert.deepEqual(later.amounts, [100, 0, 900]);
  assert.ok(bestDelayedFills(rows, baseline, 5, 10).edgePercent > later.edgePercent);
});

test("A matched cash path can keep all visits without implying all cutoff paths settle", () => {
  const report = startSameVisitCeiling(1);
  const rows = [100, 80].map((nav, i) => ({ i, deposit: i === 0, nav, headroom: 800, minOrderCents: 100 }));
  const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
  report.add(0, rows, 1000, protocol);
  report.add(1, rows.map((row) => ({ ...row, headroom: 300 })), 1000, protocol);
  const costs = report.report();
  assert.equal(costs.covered, 1);
  assert.equal(costs.byMaxDelay[1].positivePaths, 1);
  assert.equal(costs.byMaxDelay[1].weightedPossibleEdgePercent, null);
});

test("A fixed visit cost can make the exact optimizer decline an otherwise profitable new date", () => {
  const rows = [100, 70, 50, 110].map((nav) => ({ nav, headroom: 100, minOrderCents: 2 }));
  const baseline = [10, 0, 0, 0];
  const free = solveSameVisit(rows, baseline, 5, 10, { extraVisitCostCents: 0 });
  assert.equal(free.extraVisitUsed, true);
  assert.deepEqual(free.amounts, [2, 0, 8, 0]);
  close(free.edgePercent, brute(rows, baseline, 5, 10, 0));
  const costly = solveSameVisit(rows, baseline, 5, 10, { extraVisitCostCents: 50 });
  assert.equal(costly.extraVisitUsed, false);
  assert.deepEqual(costly.amounts, baseline);
});

test("Only one formerly empty purchase date is allowed, including scaled fractional fixed costs", () => {
  const rows = [150, 105, 140, 100, 180].map((nav) => ({ nav, headroom: 6, minOrderCents: 2 }));
  const baseline = [6, 0, 6, 0, 4];
  for (const horizon of [1, 5]) for (const cost of [0, 1, 3, 10]) {
    const result = solveSameVisit(rows, baseline, horizon, 10, { extraVisitCostCents: cost });
    close(result.edgePercent, brute(rows, baseline, horizon, 10, cost));
    assert.ok(result.amounts.filter((amount, i) => !baseline[i] && amount > 0).length <= 1);
    assert.ok(result.amounts.every((amount, i) => !baseline[i] || amount >= rows[i].minOrderCents));
  }
  assert.ok(solveSameVisit(rows, baseline, 1, 10, { extraVisitCostCents: 0 }).edgePercent <
    bestDelayedFills(rows, baseline, 1, 10).edgePercent);
});

test("Selecting a single delay and fee reproduces that exact cell of the full audit", () => {
  const reports = [startSameVisitCeiling(1, { includeOneExtraVisit: true }),
    startSameVisitCeiling(1, { includeOneExtraVisit: true, delays: [5], visitCosts: [10] })];
  const rows = [2, 1.4, 1.2, 2.2].map((nav, i) => ({
    date: "2030-01-0" + (i + 2), nav, i, deposit: i === 0, headroom: 1000, minOrderCents: 100
  }));
  for (const audit of reports) for (const mask of [0, 1]) audit.add(mask, rows, 1000, { reservePercent: 50, purchaseFeeBps: 0 });
  const [full, slice] = reports.map((audit) => audit.report());
  const { withOneAdditionalVisit, ...same } = full.byMaxDelay[5];
  assert.deepEqual(slice.byMaxDelay, { 5: { ...same, withOneAdditionalVisit: { 10: withOneAdditionalVisit[10] } } });
  assert.throws(() => startSameVisitCeiling(1, { delays: [5, 1] }), /ascending subsets/);
});
