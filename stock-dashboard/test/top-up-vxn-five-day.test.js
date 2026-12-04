const assert = require("node:assert/strict");
const test = require("node:test");
const { auditVxnShortSpan } = require("../lib/top-up-vxn-five-day");
const { fillTrace } = require("../lib/top-up-burst-study");

const protocol = { budgetCents: 400, reservePercent: 50, purchaseFeeBps: 0 };

function fixture() {
  return [10, 5, 8, 11, 14, 12, 10, 7, 8, 9, 10, 10, 10, 12, 13, 8, 7, 5, 10, 7, 6, 8, 9, 10].map((nav, i) => ({
    date: `2030-01-${String(i + 1).padStart(2, "0")}`, i, nav, deposit: i % 6 === 0, headroom: 400
  }));
}

test("fixed VXN cutoff respects paired availability, compares identical principal and isolates each lag", () => {
  const plan = fixture();
  const dates = plan.filter(({ deposit }) => deposit).map(({ date }) => date);
  const ranks = new Map(dates.map((date, i) => [date, [[90, 89], [null, 99], [80, 95], [93, null]][i]]));
  const result = auditVxnShortSpan(plan, ranks, protocol);
  assert.equal(result.principalCents, 1600);
  assert.equal(result.lots, 4);
  assert.equal(result.coveredLots, 2);
  const value = (lags) => fillTrace(plan, protocol.budgetCents, protocol, lags).markedFundCents;
  const baseline = value([0, 0, 0, 0]);
  const pct = (v) => (v / baseline - 1) * 100;
  const same = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10);
  for (const { lag, fixed, conservativeLag1, sensitivityLag0 } of result.spans) {
    assert.deepEqual(conservativeLag1.triggerDates, [dates[0]]);
    assert.deepEqual(sensitivityLag0.triggerDates, [dates[2]]);
    same(fixed.edgeVsEarliestPercent, pct(value([lag, lag, lag, lag])));
    same(conservativeLag1.edgeVsEarliestPercent, pct(value([lag, 0, 0, 0])));
    same(sensitivityLag0.edgeVsEarliestPercent, pct(value([0, 0, lag, 0])));
    const choices = Array.from({ length: lag + 1 }, (_, i) => i);
    same(conservativeLag1.triggerDatesCeilingPercent, pct(Math.max(...choices.map((i) => value([i, 0, 0, 0])))));
    assert.deepEqual(conservativeLag1.omitOneRangePercent, [0, 0]);
  }
  ranks.delete(dates[0]);
  assert.throws(() => auditVxnShortSpan(plan, ranks, protocol), /Missing coverage annotation/);
});

test("without VXN data, the VXN arms leave all deposits in earliest rather than dropping them", () => {
  const plan = fixture();
  const ranks = new Map(plan.filter(({ deposit }) => deposit).map(({ date }) => [date, [null, null]]));
  const result = auditVxnShortSpan(plan, ranks, protocol);
  assert.equal(result.principalCents, 1600);
  assert.equal(result.coveredLots, 0);
  for (const { conservativeLag1, sensitivityLag0 } of result.spans) {
    for (const mode of [conservativeLag1, sensitivityLag0]) assert.deepEqual(mode, {
      waits: 0, edgeVsEarliestPercent: 0, triggerDates: [], triggerDatesCeilingPercent: 0, omitOneRangePercent: null
    });
  }
});
