const test = require("node:test");
const assert = require("node:assert/strict");
const { solveVisitCorridor } = require("../lib/nq-southern-fifo-visits");

test("A visit count limit can bind, but the same count does not require the same dates", () => {
  const plan = [4, 2, 2].map((headroom, i) => ({ headroom, deposit: i === 0, minOrderCents: 2, nav: [10, 5, 4][i] }));
  const [same, plus] = solveVisitCorridor(plan, [4, 0, 0], 2, 10, [1, 2]);
  assert.equal(same.upperEdgePercent, 0);
  assert.equal(plus.addedDates, 2);
  assert.equal(plus.removedDates, 1);
  assert.equal(plus.upperEdgePercent, plus.unrestrictedEdgePercent);
  plan[2].headroom = 4;
  const [shifted] = solveVisitCorridor(plan, [4, 0, 0], 2, 10, [1]);
  assert.equal(shifted.orderDates, 1);
  assert.equal(shifted.addedDates, 1);
  assert.equal(shifted.removedDates, 1);
  assert(shifted.upperEdgePercent > 0);
});

test("The combined visit solver matches exhaustive cent-valued queues under fees, minimums and shared budget", () => {
  const sum = (xs) => xs.reduce((p, x) => p + x, 0);
  for (const cap of [2, 4]) for (const min of [1, 2]) for (const delay of [1, 2]) {
    const base = [2, 0, 0, 2, 0, 0];
    const plan = base.map((_, i) => ({ headroom: i === 4 ? 0 : cap, minOrderCents: min,
      nav: [7, 2, 5, 5, 2, 3][i], deposit: i === 0 || i === 3 }));
    const earliest = sum(base.map((n, i) => n / plan[i].nav)), budget = 2;
    let best = earliest;
    const enumerate = (i, spent, net, dates) => {
      if (i === plan.length) {
        if (spent === 4) best = Math.max(best, net);
        return;
      }
      const row = plan[i];
      for (let n = 0; n <= row.headroom; n++) {
        const d = dates + Number(n > 0), next = spent + n;
        if (n > 0 && n < min || d > budget || next > sum(base.slice(0, i + 1)) ||
            next < sum(base.slice(0, Math.max(0, i - delay + 1)))) continue;
        const units = (n - Math.max(0, n - base[i]) * 10 / 10010) / row.nav;
        enumerate(i + 1, next, net + units, d);
      }
    };
    enumerate(0, 0, 0, 0);
    const [result] = solveVisitCorridor(plan, base, delay, 10, [budget]);
    assert(Math.abs(result.upperEdgePercent - (best / earliest - 1) * 100) < 1e-8);
  }
});

test("The changed-block frontier matches brute force with a shared visit budget", () => {
  const base = [4, 0, 0, 2, 2, 0];
  const plan = base.map((_, i) => ({ headroom: [4, 2, 2, 4, 4, 4][i], minOrderCents: 2,
    nav: [10, 3, 4, 4, 6, 4.5][i], deposit: i === 0 || i === 3 }));
  const earliest = base.reduce((units, n, i) => units + n / plan[i].nav, 0);
  const best = [0, 0, 0];
  const enumerate = (i, orders, spent, units, trace) => {
    if (i === base.length) {
      if (spent !== 8) return;
      const changed = [0, 3].filter((j) => trace.slice(j, j + 3).some((n, k) => n !== base[j + k])).length;
      for (let k = changed; k < best.length; k++) best[k] = Math.max(best[k], 100 * (units / earliest - 1));
      return;
    }
    for (let n = 0; n <= plan[i].headroom; n++) {
      const visits = orders + Number(n > 0), total = spent + n;
      if (n === 1 || visits > 3 || total > base.slice(0, i + 1).reduce((a, b) => a + b, 0) ||
          total < base.slice(0, Math.max(0, i - 1)).reduce((a, b) => a + b, 0)) continue;
      enumerate(i + 1, visits, total, units + (n - Math.max(0, n - base[i]) * 10 / 10010) / plan[i].nav, [...trace, n]);
    }
  };
  enumerate(0, 0, 0, 0, []);
  const reference = (best[1] + best[2]) / 2;
  assert(best[2] > best[1] && best[1] > 0);
  const [result] = solveVisitCorridor(plan, base, 2, 10, [3], { reference });
  const coverage = result.changeCoverage;
  assert.equal(coverage.fundingBlocks, 2);
  assert.equal(coverage.minimumChangedBlocksAtReference, 2);
  assert.equal(coverage.upperEdgePercentByMaxChangedBlocks.length, best.length);
  for (const [i, edge] of coverage.upperEdgePercentByMaxChangedBlocks.entries()) assert(Math.abs(edge - best[i]) < 1e-8);
  const [unreachable] = solveVisitCorridor(plan, base, 2, 10, [3], { reference: best[2] + 1 });
  assert.equal(unreachable.changeCoverage.minimumChangedBlocksAtReference, null);
});
