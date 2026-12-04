const test = require("node:test");
const assert = require("node:assert/strict");
const { auditAnnualCutoffSensitivity } = require("../lib/top-up-annual-cutoff-sensitivity");

const audit = (values, control, funds = values.map(() => 100)) => {
  const paths = funds.map((fundValue, mask) => ({ mask, fundValue }));
  const profile = (edges) => edges.map((edge) => ({ edge, shape: { compatible: true } }));
  return auditAnnualCutoffSensitivity(paths, { blind: profile(control), rule: profile(values) }, Math.log2(paths.length)).pairedRules.rule;
};

test("An interior cutoff probability can beat both controls without surviving arbitrary path mixtures", () => {
  const result = audit([-1, 3, 3, -1], [0, 0, 0, 0]);
  assert.deepEqual(result.arbitraryCutoffMixRange, { vsEarliestPoints: [-1, 3], vsFirstEligiblePoints: [-1, 3] });
  assert.equal(result.jointWinningPaths, 2);
  assert.equal(result.jointlyWinsEveryPath, false);
  const intervals = result.independentSameProbabilityIntervals;
  assert.deepEqual(intervals.map(({ status }) => status),
    ["does_not_beat_both", "boundary_unresolved", "beats_both", "boundary_unresolved", "does_not_beat_both"]);
  const win = intervals[2];
  assert.ok(win.from > 0.146 && win.from < 0.147 && win.through > 0.853 && win.through < 0.854);
  assert.deepEqual(result.independentSensitivity.find(({ probability }) => probability === 0.25),
    { probability: 0.25, vsEarliestPoints: 0.5, vsFirstEligiblePoints: 0.5 });
});

test("Beating each comparator under different probabilities is not a joint win", () => {
  const result = audit([-1, 1], [-2, 2]);
  assert.equal(result.jointWinningPaths, 0);
  assert.deepEqual(result.independentSameProbabilityIntervals, [{ from: 0, through: 1, status: "does_not_beat_both" }]);
  assert.equal(audit([1, 3], [0, 0]).jointlyWinsEveryPath, true);
});

test("Reweighting preserves baseline fund-value weights and refuses incomplete matched paths", () => {
  const result = audit([0, 2, 3, 10], [1, 1, 1, 1], [100, 300, 200, 500]);
  const score = result.independentSensitivity.find(({ probability }) => probability === 0.25);
  const expected = (3 * (2 * 300 + 3 * 200) + 10 * 500) / (9 * 100 + 3 * (300 + 200) + 500);
  assert.ok(Math.abs(score.vsEarliestPoints - expected) < 1e-12);
  assert.ok(Math.abs(score.vsFirstEligiblePoints - (expected - 1)) < 1e-12);
  assert.deepEqual(audit([0, null], [0, 0]), { pairedPaths: 1, complete: false });
});
