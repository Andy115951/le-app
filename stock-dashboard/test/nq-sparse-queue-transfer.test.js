const test = require("node:test");
const assert = require("node:assert/strict");
const { auditSparseQueueTransfer } = require("../lib/nq-sparse-queue-transfer");
const { summarizeSparsePaydays } = require("../lib/nq-southern-sparse-queue");

test("Older funds share mature months, an identical mark, and frozen decisions; only NAV changes the score", () => {
  const days = ["01", "02", "03"].flatMap((m) => ["02", "14", "28"].map((d) => `2025-${m}-${d}`)).concat("2025-04-02");
  const make = (specialNav) => days.map((date, i) => ({ date, nav: i === 2 ? specialNav : 10, minOrderCents: 100,
    priorCloseDate: new Date(Date.parse(date) - 86400000).toISOString().slice(0, 10), bucket: i === 0 ? "drop" : "neither" }));
  const funds = { cathay: make(8), guangfa: make(12) };
  const market = funds.cathay.map(({ priorCloseDate }, i) => ({ date: priorCloseDate, adjustedClose: 100 + i }));
  const protocol = { waitSessions: 3, ordinaryCents: 16000, budgetCents: 4000, reservePercent: 50, purchaseFeeBps: 0, minRelativeEdgePercent: 0.5 };
  const cohorts = [{ from: "2025-01-01", through: "2025-04-02", funds }];
  const result = auditSparseQueueTransfer({ cohorts, market, protocol });
  const [scenario] = result.windows[0].scenarios;
  assert.deepEqual(scenario.months, ["2025-01", "2025-02"]);
  assert.equal(scenario.mark, "2025-03-28");
  for (const amounts of Object.values(scenario.funds)) for (const amount of amounts)
    for (const lane of Object.values(amount.bySchedule)) {
      if (amount.budgetCents === 80000 && lane.status === "unsettled_earliest") continue;
      assert.equal(lane.mark, scenario.mark);
      assert.equal(lane.principalCents, 2 * amount.budgetCents);
    }
  const get = (fund) => scenario.funds[fund][0].bySchedule[1].policies.twoDays;
  assert.deepEqual(get("cathay").requested, get("guangfa").requested);
  assert(get("cathay").edgePercent > 0 && get("guangfa").edgePercent < 0);
  assert.equal(result.authorizesChange, false);
  const extended = auditSparseQueueTransfer({ cohorts, market, protocol, allPaydays: true });
  for (const [i, panel] of extended.windows[0].scenarios.entries()) {
    const compact = result.windows[0].scenarios[i];
    assert.equal(panel.mark, compact.mark);
    assert.deepEqual(panel.months, compact.months);
    for (const [fund, sizes] of Object.entries(panel.funds)) for (const [j, size] of sizes.entries()) {
      assert.deepEqual(Object.keys(size.bySchedule).map(Number), Array.from({ length: 28 }, (_, n) => n + 1));
      for (const day of [1, 14, 28]) assert.deepEqual(size.bySchedule[day], compact.funds[fund][j].bySchedule[day]);
    }
  }
  assert.throws(() => auditSparseQueueTransfer({ cohorts, market: market.slice(1), protocol }), /earlier Nasdaq close/);
});

test("A schedule does not pass when a capacity lane is missing or its edge depends on its best action year", () => {
  const lane = (edgePercent, omitOneActionYearWorstEdgePercent = 0.1) => ({
    policies: { fiveDays: { edgePercent, omitOneActionYearWorstEdgePercent, requested: [{}] } }
  });
  const result = summarizeSparsePaydays([
    { 1: lane(0.7), 2: lane(0.2, 0), 3: lane(0.8), 4: lane(0.7) },
    { 1: lane(null), 2: lane(0.9), 3: lane(0.9), 4: lane(-0.1) }
  ], 0.5).fiveDays;
  assert.deepEqual(result.allLanesPositivePaydays, [2, 3]);
  assert.deepEqual(result.allLanesPositiveAfterOmissionPaydays, [3]);
  assert.deepEqual(result.allLanesAtReferencePaydays, [3]);
  assert.deepEqual(result.edgeRangePercent, [-0.1, 0.9]);
  assert.equal(result.unpriced, 49);
});
