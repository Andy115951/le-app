const test = require("node:test");
const assert = require("node:assert/strict");
const { cutoffExtreme, auditAllCutoffPatterns } = require("../lib/top-up-actionable-all-cutoffs");

test("each fixed-count cutoff bound matches brute force with unequal baseline units", () => {
  const lanes = [
    [[2, 0.3], [1, -0.2]], [[5, -0.7], [9, 1.8]], [[3, 0.8], [1, -1.6]],
    [[1, -0.4], [8, 0.5]], [[2, 1.2], [9, 1.5]]
  ].map((pair) => pair.map(([weight, payoff]) => ({ weight, payoff })));
  const brute = Array.from({ length: 2 ** lanes.length }, (_, mask) => {
    const offsets = lanes.map((_, i) => (mask >> i) & 1);
    const selected = lanes.map((pair, i) => pair[offsets[i]]);
    return { count: offsets.reduce((a, b) => a + b, 0),
      edge: selected.reduce((a, b) => a + b.payoff, 0) / selected.reduce((a, b) => a + b.weight, 0) };
  });
  for (let k = 0; k <= lanes.length; k++) {
    const values = brute.filter(({ count }) => count === k).map(({ edge }) => edge);
    for (const high of [false, true]) {
      const result = cutoffExtreme(lanes, k, high);
      assert.equal(result.missed.length, k);
      assert.ok(Math.abs(result.edgePercent - (high ? Math.max(...values) : Math.min(...values))) < 1e-10);
    }
  }
  assert.ok(cutoffExtreme(lanes, 0).edgePercent > 0 && cutoffExtreme(lanes, 5).edgePercent > 0);
  assert.ok(cutoffExtreme(lanes, 2).edgePercent < 0);
});

test("mixed-cutoff witnesses reprice and overlapping extra lots cannot be scored", () => {
  const protocol = { reservePercent: 50, waitSessions: 22, purchaseFeeBps: 0 }, lot = 80000;
  const capacity = Array.from({ length: 24 }, (_, i) => ({
    date: new Date(Date.UTC(2024, i < 12 ? 0 : 1, 4 + i % 12)).toISOString().slice(0, 10),
    nav: 1 + (i % 5) / 20, headroom: 20000, minOrderCents: 100
  }));
  const receipts = [{ index: 0, nominal: "2024-01-04" }, { index: 12, nominal: "2024-02-04" }];
  const choose = (start) => start % 2 ? 4 : 3;
  const result = auditAllCutoffPatterns({ capacity, receipts, choose, lot, protocol });
  assert.equal(result.patternsCovered, "4");
  assert.deepEqual(result.byMissCount.map(({ weakest }) => weakest.missed.length), [0, 1, 2]);
  assert.deepEqual(result.byMissCount[2].strongest.missed, ["2024-01", "2024-02"]);
  assert.throws(() => auditAllCutoffPatterns({ capacity, receipts: [receipts[0], { ...receipts[1], index: 4 }],
    choose, lot, protocol }), /settle before the earliest next lot/);
});
