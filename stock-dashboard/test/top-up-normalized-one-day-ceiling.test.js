const assert = require("node:assert/strict");
const test = require("node:test");
const { fillTrace } = require("../lib/top-up-burst-study");
const { oneDayCeiling, releaseMatrix, shortSpanCeiling } = require("../lib/top-up-normalized-one-day-ceiling");

const protocol = { budgetCents: 400, purchaseFeeBps: 12, reservePercent: 50 };

function fixture() {
  return [10, 8, 12, 16, 10, 5, 10].map((nav, i) => ({ nav, i, date: `2030-01-0${i + 1}`,
    deposit: [0, 2, 4].includes(i), headroom: 400, minOrderCents: 100 }));
}

test("one-day ceiling equals exhaustive shared-quota enumeration for each constraint", () => {
  const plan = fixture();
  const active = [true, true, false];
  const bound = oneDayCeiling(plan, active, protocol);
  assert.equal(bound.mark, plan.at(-1).date);
  assert.equal(bound.principalCents, 1200);
  assert.equal(bound.positiveWaitLots, 2);
  assert.equal(bound.positiveSignalLots, 1);
  const evaluate = (lags) => fillTrace(plan, protocol.budgetCents, protocol, lags).markedFundCents;
  const earliest = evaluate([0, 0, 0]);
  const outcomes = Array.from({ length: 8 }, (_, bits) => {
    const lags = [0, 1, 2].map((j) => (bits >> j) & 1);
    return { lags, terminal: evaluate(lags), waits: lags.filter(Boolean).length };
  });
  const { policies } = bound;
  const near = (score, value) => assert.ok(Math.abs(score.edgeVsEarliestPercent - (value / earliest - 1) * 100) < 1e-10);
  near(policies.observedSignal, evaluate(active.map(Number)));
  near(policies.allDatesBest, Math.max(...outcomes.map(({ terminal }) => terminal)));
  near(policies.allDatesWorst, Math.min(...outcomes.map(({ terminal }) => terminal)));
  near(policies.sameWaitCountBest, Math.max(...outcomes.filter(({ waits }) => waits === 2).map(({ terminal }) => terminal)));
  near(policies.signalDatesBest, Math.max(...outcomes.filter(({ lags }) => !lags[2]).map(({ terminal }) => terminal)));
});

test("one-day ceiling refuses to assume separate lots when shared headroom forces overlap", () => {
  const plan = fixture();
  plan[1].headroom = 100;
  assert.deepEqual(oneDayCeiling(plan, [true, true, false], protocol),
    { status: "unproven_lot_independence", lots: 3, firstUnsettledLot: plan[0].date });
});

test("a positive delay mode can be absent when DCA makes both release choices execute identically", () => {
  const plan = fixture().map((row) => ({ ...row, headroom: row.deposit ? 0 : row.headroom }));
  const result = oneDayCeiling(plan, [true, true, false], protocol, { includeExecution: true });
  assert.equal(result.positiveWaitLots, 0);
  assert.equal(result.policies.sameWaitCountBest.waits, 2);
  for (const { edgeVsEarliestPercent } of Object.values(result.policies)) assert.equal(edgeVsEarliestPercent, 0);
  assert.deepEqual(result.execution.observedSignal,
    { intendedWaitLots: 2, changedFillLots: 0, changedFillDays: 0, movedPrincipalCents: 0 });
});

test("flat NAV can hide a partial move: count shifted cents once and validate the selected delays", () => {
  const plan = fixture().map((row, i) => ({ ...row, nav: 10, headroom: i === 0 ? 300 : row.headroom }));
  const matrix = releaseMatrix(plan, [true, false, true], protocol, 1);
  const lags = [1, 0, 1];
  assert.ok(Math.abs(matrix.score(lags).edgeVsEarliestPercent) < 1e-10);
  assert.deepEqual(matrix.executionImpact(lags),
    { intendedWaitLots: 2, changedFillLots: 2, changedFillDays: 4, movedPrincipalCents: 300 });
  assert.throws(() => matrix.executionImpact([1, 0, 2]), /eligible release lag/);
  assert.throws(() => matrix.score([1]), /eligible release lag/);
});

test("nested short ceilings match all constrained calendar arrangements, including intermediate release dates", () => {
  const plan = [10, 12, 11, 9, 7, 6, 10, 20, 16, 18, 19, 8, 10, 10].map((nav, i) => ({
    i, nav, date: `2030-01-${String(i + 1).padStart(2, "0")}`, deposit: i === 0 || i === 7, headroom: 400
  }));
  const evaluate = (lags) => fillTrace(plan, protocol.budgetCents, protocol, lags).markedFundCents;
  const reference = evaluate([0, 0]);
  const near = (row, expected) => assert.ok(Math.abs(row.edgeVsEarliestPercent - (expected / reference - 1) * 100) < 1e-10);
  const spans = shortSpanCeiling(plan, [true, false], protocol);
  assert.deepEqual(spans.map(({ maxLag }) => maxLag), [1, 3, 5]);
  for (const { maxLag, policies, status, principalCents, mark } of spans) {
    assert.equal(status, "priced");
    assert.equal(principalCents, 800);
    assert.equal(mark, plan.at(-1).date);
    const lags = Array.from({ length: maxLag + 1 }, (_, i) => i);
    const outcomes = lags.flatMap((a) => lags.map((b) => evaluate([a, b])));
    near(policies.allDatesBest, Math.max(...outcomes));
    near(policies.allDatesWorst, Math.min(...outcomes));
    near(policies.signalDatesBest, Math.max(...lags.map((a) => evaluate([a, 0]))));
    near(policies.fixedDelay, evaluate([maxLag, maxLag]));
    near(policies.signalDelay, evaluate([maxLag, 0]));
  }
  near(spans.at(-1).policies.allDatesBest, evaluate([5, 4]));
});

test("a longer window cannot claim a bound when one of its choices overlaps the next funded lot", () => {
  const results = shortSpanCeiling(fixture(), [true, true, false], protocol);
  assert.equal(results[0].status, "priced");
  assert.deepEqual(results.slice(1).map(({ status, firstUnsettledLag }) => [status, firstUnsettledLag]),
    [["unproven_lot_independence", 2], ["unproven_lot_independence", 2]]);
});
