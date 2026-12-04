const assert = require("node:assert/strict");
const test = require("node:test");
const { buildExecutionSelector, CANDIDATES } = require("../lib/top-up-execution-selector");

const day = (month, date) => new Date(Date.UTC(2030, month, date)).toISOString().slice(0, 10);
const calendar = Array.from({ length: 17 }, (_, i) => [1, 27].map((d) =>
  ({ date: day(i, d), ready: day(i + 1, d === 1 ? 1 : 15) }))).flat();
const panel = calendar.map(({ date }, i) => {
  const month = Math.floor(i / 2);
  const edges = Object.fromEntries(CANDIDATES.map((key) => [key, -0.01]));
  return { date, edges: { ...edges, direction: 0.02, fixedFit: month === 12 ? 2.5 : -0.1,
    annualFit: month === 13 ? 10 : -0.05 } };
});

test("selection uses only complete, released earlier months and guards against a one-month winner", () => {
  const { bySize, boundaryMonthsExcluded } = buildExecutionSelector(calendar, { small: panel });
  const { decisions, alternatives, hindsightFixedWinner } = bySize.small;
  assert.deepEqual(boundaryMonthsExcluded, ["2030-01", "2031-05"]);
  assert.equal(alternatives, 4);
  assert.equal(decisions[0].month, "2031-03");
  assert.equal(decisions[0].trainingFrom, "2030-02");
  assert.equal(decisions[0].trainingThrough, "2031-01");
  assert.equal(decisions[0].lastTrainingReady, "2031-02-15");
  assert.equal(decisions[0].naive.policy, "fixedFit");
  assert.equal(decisions[0].naive.edgeVsEarliestPoints, -0.1);
  assert.equal(decisions[0].guarded.policy, "direction");
  assert.equal(hindsightFixedWinner.policy, "direction");
  assert.deepEqual(bySize.small.naive.worstOmitEvaluationMonth, { month: "2031-04", meanEdgeVsEarliestPoints: -0.1 });
  const future = panel.map((row) => row.date >= "2031-03-01" ? { ...row, edges: { ...row.edges, annualFit: 90 } } : row);
  const revised = buildExecutionSelector(calendar, { small: future }).bySize.small;
  assert.deepEqual(revised.decisions.map(({ naive, guarded }) => [naive.policy, guarded.policy]),
    decisions.map(({ naive, guarded }) => [naive.policy, guarded.policy]));
  assert.equal(revised.hindsightFixedWinner.policy, "annualFit");
});

test("do not compress incomplete months or admit marks only known on the decision day", () => {
  const changedReady = calendar.map((row) => row.date === "2031-01-27" ? { ...row, ready: "2031-03-01" } : row);
  const next = buildExecutionSelector(changedReady, { small: panel });
  assert.equal(next.bySize.small.decisions[0].month, "2031-04");
  const gap = buildExecutionSelector(calendar, { small: panel, large: panel.filter(({ date }) => date !== "2030-09-27") });
  assert.deepEqual(gap.incompleteMonths, ["2030-09"]);
  assert.equal(gap.bySize.small.months, 0);
  assert.equal(gap.bySize.large.hindsightFixedWinner.policy, null);
  assert.equal(gap.bySize.large.naive.worstOmitEvaluationMonth, null);
});

test("all non-positive policies leave the decision with earliest execution", () => {
  const flat = panel.map((row) => ({ ...row, edges: Object.fromEntries(CANDIDATES.map((key) => [key, -1])) }));
  const result = buildExecutionSelector(calendar, { small: flat }).bySize.small;
  assert.equal(result.naive.usedWaitingPolicyMonths, 0);
  assert.equal(result.guarded.meanEdgeVsEarliestPoints, 0);
  assert.equal(result.hindsightFixedWinner.policy, "earliest");
});
