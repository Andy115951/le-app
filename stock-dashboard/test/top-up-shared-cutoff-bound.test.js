const test = require("node:test");
const assert = require("node:assert/strict");
const { solveSharedCutoffBound, scenarioEdges, fixedPlanTransferAttribution, quotaGuardLag,
  withGrossQuota } = require("../lib/top-up-shared-cutoff-bound");
const { solveConvexCeiling } = require("../lib/top-up-joint-convex");
const { priceSparseFriction } = require("../lib/top-up-day28-sparse-consensus");

test("the common-cutoff bound agrees with an exhaustive mixture LP including a shared skip", () => {
  const lane = (weight, a, b) => ({ weight, payoff: { earliest: 0, a, b } });
  const panel = { id: "synthetic", months: ["2024-01", "2024-02"],
    lanes: [[lane(2, 0.3, -0.1), lane(3, -0.1, 0.3)], [lane(3, -0.1, 0.3), lane(2, 0.3, -0.1)]] };
  const keys = ["earliest", "a", "b"];
  for (const mayCancel of [false, true]) {
    const complete = [[], [0], [1], [0, 1]].flatMap((missed) =>
      (mayCancel ? [null, 0, 1] : [null]).map((cancelled) => scenarioEdges(panel, keys, missed, cancelled)));
    const expected = solveConvexCeiling(Object.fromEntries(keys.map((key) => [key, complete.map((row) => row[key])])));
    const result = solveSharedCutoffBound([panel], keys, mayCancel);
    assert.ok(result.casesCheckedByOptimizer > 2);
    assert.ok(Math.abs(result.achievedPercent - expected.achievedPercent) < 1e-8);
    assert.ok(Math.abs(result.upperPercent - expected.upperPercent) < 1e-8);
    const realized = complete.map((row) => Object.entries(result.weights)
      .reduce((sum, [key, weight]) => sum + weight * row[key], 0));
    assert.ok(Math.abs(Math.min(...realized) - result.achievedPercent) < 1e-8);
  }
});

test("two access budgets match an exhaustive LP over paired whole rules", () => {
  const lane = (weight, a, b) => ({ weight, payoff: { earliest: 0, a, b } });
  const panel = { id: "synthetic", months: ["2024-01", "2024-02"],
    lanes: [[lane(2, 0.3, -0.1), lane(3, -0.1, 0.3)], [lane(3, 0.1, -0.2), lane(2, -0.3, 0.2)]] };
  const keys = ["earliest", "a", "b"];
  const pairs = keys.flatMap((a) => keys.map((b) => ({ key: a === b && a === "earliest" ? a : a + ":" + b, a, b })));
  for (const cancelOne of [false, true]) {
    const scenarios = [[], [0], [1], [0, 1]].flatMap((missed) =>
      (cancelOne ? [null, 0, 1] : [null]).map((cancelled) =>
        [0, 1].map((access) => scenarioEdges(panel, keys, missed, cancelled, access))));
    const direct = solveConvexCeiling(Object.fromEntries(pairs.map(({ key, a, b }) =>
      [key, scenarios.map(([early, late]) => early[a] + late[b])])));
    const result = solveSharedCutoffBound([panel], keys, cancelOne, { routed: true });
    assert.ok(Math.abs(result.upperPercent - direct.upperPercent) < 1e-8);
    for (const weights of result.weights) {
      assert.ok(Math.abs(Object.values(weights).reduce((a, b) => a + b, 0) - 1) < 1e-8);
    }
    assert.ok(result.achievedPercent > solveSharedCutoffBound([panel], keys, cancelOne).achievedPercent);
  }
});

test("transfer attribution preserves dates, ordinary fills, and the method when valuation only changes scale", () => {
  const dates = ["2024-01", "2024-02"], lot = 80000;
  const protocol = { reservePercent: 50, waitSessions: 22, purchaseFeeBps: 0 };
  const capacity = dates.flatMap((month, m) => Array.from({ length: 14 }, (_, i) => ({
    date: `${month}-${String(i + 1).padStart(2, "0")}`, grossCents: 80000, headroom: i ? 80000 : 65000,
    minOrderCents: 100, nav: 1 + (m ? -i : i) * 0.01
  })));
  const receipts = [{ index: 0, nominal: "2024-01-01" }, { index: 14, nominal: "2024-02-01" }];
  const market = capacity.map(({ date, nav }) => ({ date, adjustedClose: nav * 100 }));
  const wide = [0, 1].map((offset) => {
    const starts = receipts.map(({ index }) => index + offset);
    const plan = capacity.map((row, i) => ({ ...row, i, deposit: starts.includes(i) }));
    const a = priceSparseFriction(plan, lot, protocol, [1, 1], false).netAt10BpsPercent;
    return { id: "southern:synthetic:" + offset, panel: "southern", mark: capacity.at(-1).date, fundingMonths: dates,
      edges: { earliest: 0, a }, waitsByRule: { earliest: [], a: starts.map((i) => ({ date: capacity[i].date, lag: 1 })) } };
  });
  const options = { market, southern: { capacity, receipts }, wide, protocol, policies: { fixed: { a: 1 } } };
  const r = fixedPlanTransferAttribution(options).fixed;
  assert.ok(Math.abs(r.announcedNav.weakestPercent - r.announcedIndex.weakestPercent) < 1e-8);
  assert.ok(Math.abs(r.flatNav.weakestPercent - r.flatIndex.weakestPercent) < 1e-8);
  assert.ok(Math.abs(r.sameScheduleEffects.navAtFlatQuotaPoints) < 1e-8);
  assert.ok(Math.abs(r.sameScheduleEffects.jointInteractionPoints) < 1e-8);
  assert.throws(() => fixedPlanTransferAttribution({ ...options, market: market.slice(1) }), /exact same-day index/);
  const altered = [{ ...capacity[0], headroom: 59000 }, ...capacity.slice(1)];
  assert.throws(() => fixedPlanTransferAttribution({ ...options, southern: { receipts, capacity: altered } }), /preserve the dated ordinary/);
});

test("quota vetoes only use current gross quota, extra headroom and order minimum", () => {
  const parameters = { lag: 3, lot: 80000, protocol: { reservePercent: 75 } };
  const pick = (guard, grossCents, headroom, minOrderCents = 100) =>
    quotaGuardLag({ ...parameters, guard, row: { grossCents, headroom, minOrderCents } });
  assert.equal(pick("match200", 20000, 4000), 3);
  assert.equal(pick("match200", 50000, 4000), 0);
  assert.equal(pick("keepFirstFill", 50000, 20000), 3);
  assert.equal(pick("keepFirstFill", 50000, 20001), 0);
  assert.equal(pick("keepFirstFill", 50000, 10000, 12000), 3);
  assert.equal(pick("keepFirstFill", 80000, 60000, 21000), 0);
  assert.equal(quotaGuardLag({ ...parameters, guard: "match200", lag: 0 }), 0);
});

test("quota training changes only extra capacity and preserves dated ordinary execution", () => {
  const source = [{ date: "2024-01-02", grossCents: 20000, headroom: 4000, minOrderCents: 100, deposit: true, nav: 1.2 },
    { date: "2024-01-03", grossCents: 20000, headroom: 20000, minOrderCents: 500, nav: 1.3 }];
  assert.deepEqual(withGrossQuota(source, 20000), source);
  for (const cap of [40000, 100000]) {
    assert.deepEqual(withGrossQuota(source, cap), source.map((row, i) =>
      ({ ...row, grossCents: cap, headroom: cap - (i ? 0 : 16000) })));
  }
  assert.equal(source[0].headroom, 4000);
  assert.throws(() => withGrossQuota(source, 15999), /preserve the dated ordinary/);
  assert.throws(() => withGrossQuota(source, 20000.5), /cent amount/);
});
