const test = require("node:test");
const assert = require("node:assert/strict");
const { robustCutoffPlan } = require("../lib/top-up-cutoff-oracle");
const { auditAllCutoffPatterns } = require("../lib/top-up-actionable-all-cutoffs");

test("the budgeted robust frontier agrees with an exhaustive max-min search", () => {
  const lags = [0, 1, 3];
  const lanes = [
    [[2, 1, 4], [1, 2, -4]],
    [[4, -2, 3], [3, 1, 1]],
    [[3, 1, 1], [7, -2, 3]]
  ].map((pair) => pair.map(([weight, one, three]) => ({ 0: { weight, payoff: 0 },
    1: { weight, payoff: one }, 3: { weight, payoff: three } })));
  for (const conditional of [false, true]) {
    const menu = conditional ? lags.flatMap((a) => lags.map((b) => [a, b])) : lags.map((lag) => [lag, lag]);
    for (let budget = 0; budget <= lanes.length; budget++) {
      let brute = 0;
      for (const a of menu) for (const b of menu) for (const c of menu) {
        const plan = [a, b, c];
        if (plan.filter((pair) => pair.some(Boolean)).length > budget) continue;
        const edges = Array.from({ length: 8 }, (_, mask) => {
          const chosen = lanes.map((pair, i) => {
            const offset = (mask >> i) & 1;
            return pair[offset][plan[i][offset]];
          });
          return chosen.reduce((sum, x) => sum + x.payoff, 0) / chosen.reduce((sum, x) => sum + x.weight, 0);
        });
        brute = Math.max(brute, Math.min(...edges));
      }
      const result = robustCutoffPlan(lanes, lags, budget, conditional);
      assert.ok(Math.abs(result.edgePercent - brute) < 1e-10);
      assert.ok(result.choices.filter(({ lags }) => lags.some(Boolean)).length <= budget);
    }
  }
  assert.ok(robustCutoffPlan(lanes, lags, 3, true).edgePercent > robustCutoffPlan(lanes, lags, 3, false).edgePercent);
});

test("the attribution separates replacing an unhelpful month from retiming it", () => {
  const protocol = { waitSessions: 22, reservePercent: 50, purchaseFeeBps: 0 }, lot = 80000;
  const capacity = ["2024-01", "2024-02"].flatMap((month, m) => Array.from({ length: 14 }, (_, i) => ({
    date: `${month}-${String(i + 1).padStart(2, "0")}`, minOrderCents: 100, headroom: 20000,
    nav: i >= 4 ? (m ? 0.8 : 1.2) : 1
  })));
  const receipts = [{ index: 0, nominal: "2024-01-01" }, { index: 14, nominal: "2024-02-01" }];
  const result = auditAllCutoffPatterns({ capacity, receipts, lot, protocol, includeAttribution: true,
    choose: (start) => start < 14 ? 3 : 0 }).attribution;
  assert.deepEqual(result.nominated, ["2024-01"]);
  assert.ok(result.observedEdgePercent < 0);
  assert.equal(result.veto.edgePercent, 0);
  assert.equal(result.retime.edgePercent, 0);
  assert.ok(result.replace.edgePercent > 0);
  assert.equal(result.replace.allowedWaitMonths[0].month, "2024-02");
});
