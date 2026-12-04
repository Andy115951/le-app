const test = require("node:test");
const assert = require("node:assert/strict");
const { bestDelayedFills, exactStageDelayPaths, summarizeStageDelayBounds } = require("../lib/top-up-review-stage-delay-bound");

function enumerate(rows, baseline, delay, bp) {
  const cumulative = baseline.map((_, i) => baseline.slice(0, i + 1).reduce((sum, n) => sum + n, 0));
  const total = cumulative.at(-1);
  const fee = 1 + bp / 10000;
  const search = (i, paid, units) => {
    if (i === rows.length) return paid === total ? units : -Infinity;
    const { headroom, minOrderCents, nav } = rows[i];
    let value = -Infinity;
    for (let order = 0; order <= Math.min(cumulative[i] - paid, headroom); order++) {
      if ((order && order < minOrderCents) || paid + order < (cumulative[i - delay] ?? 0)) continue;
      const unchanged = Math.min(order, baseline[i]);
      value = Math.max(value, search(i + 1, paid + order, units + (unchanged + (order - unchanged) / fee) / nav));
    }
    return value;
  };
  const earliest = rows.reduce((sum, { nav }, i) => sum + baseline[i] / nav, 0);
  return 100 * (search(0, 0, 0) / earliest - 1);
}

test("exact dynamic program matches exhaustive enumeration across caps, minimum sizes and costs", () => {
  let seed = 2039;
  const next = (max) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 12) % max;
  for (let attempt = 0; attempt < 90; attempt++) {
    const rows = Array.from({ length: 5 }, () => ({ nav: (80 + next(60)) / 100,
      headroom: 1 + next(5), minOrderCents: 1 + next(3) }));
    const baseline = rows.map(({ headroom, minOrderCents }) => {
      const amount = next(headroom + 1);
      return amount >= minOrderCents ? amount : 0;
    });
    if (!baseline.some(Boolean)) continue;
    for (const horizon of [0, 1, 2, 5]) {
      for (const costs of [0, 10, 50]) {
        const result = bestDelayedFills(rows, baseline, horizon, costs);
        assert.ok(Math.abs(result.edgePercent - enumerate(rows, baseline, horizon, costs)) < 1e-9);
        if (horizon === 0) assert.deepEqual(result.amounts, baseline);
      }
    }
  }
});

test("a later deeper receipt cannot fund an earlier low price, including when shallow and deep arrive together", () => {
  const rows = [100, 80, 150, 150, 150].map((nav) => ({ nav, headroom: 9, minOrderCents: 3 }));
  const reviews = [{ index: 0, level: 15 }, { index: 1, level: 20 }];
  const patterns = exactStageDelayPaths(rows, reviews, 4, 6, { reservePercent: 50 }, 10);
  assert.equal(patterns.length, 4);
  assert.ok(patterns[0].edges[0] > 0);
  assert.deepEqual(patterns[2].edges, [0, 0, 0]);
  const result = summarizeStageDelayBounds([{ episode: "fictional", delayPaths: patterns }]);
  assert.equal(result.matchedRounds, 1);
  assert.equal(result.horizons[0].meanWeakestPercent, 0);
  assert.equal(result.horizons[0].weakestAboveTenBps, 0);
  const belowMinimum = exactStageDelayPaths(rows.map((row) => ({ ...row, headroom: 10 })),
    reviews, 4, 6, { reservePercent: 50 }, 10);
  assert.equal(belowMinimum[2].status, "unsettled_earliest");
  assert.equal(summarizeStageDelayBounds([{ episode: "fictional", delayPaths: belowMinimum }]).matchedRounds, 0);
});
