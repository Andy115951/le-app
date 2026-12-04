const test = require("node:test");
const assert = require("node:assert/strict");
const { matchedPhasePlan, summarizePhases, summarizePhaseCeilings, summarizePhaseVisitBudget } = require("../lib/top-up-annual-payday-transfer");

test("A payment phase cannot drop funded months or change the common mark", () => {
  const date = (i) => new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10);
  const rows = Array.from({ length: 79 }, (_, i) => ({ date: date(i) }));
  const schedule = [{ nominal: "2030-01-14", index: 13 }, { nominal: "2030-02-14", index: 44 }];
  const ref = { months: ["2030-01", "2030-02"], mark: date(75) };
  assert.deepEqual(matchedPhasePlan(rows, schedule, ref), { end: 75, indices: [13, 44] });
  assert.throws(() => matchedPhasePlan(rows, schedule.slice(0, 1), ref), /same distinct funding months/);
  assert.throws(() => matchedPhasePlan(rows, schedule, { ...ref, mark: date(70) }), /fully settled common mark/);
});

test("A candidate must lead both controls on every phase before qualifying", () => {
  const phase = (rule, blind, every) => ({
    rules: { rule: { weightedWithinBudgetPercent: rule }, blind: { weightedWithinBudgetPercent: blind } },
    cutoffSensitivity: { pairedRules: { rule: { complete: every !== null, jointlyWinsEveryPath: every } } }
  });
  const phases = { "01": phase(1, 0.5, true), "14": phase(2, 3, false), "28": phase(2, 1, true) };
  const { rule } = summarizePhases(phases);
  assert.equal(rule.weakestVsEarliest, 1);
  assert.equal(rule.weakestVsFirstEligible, -1);
  assert.equal(rule.beatsBothOnEveryPhase, false);
  assert.equal(rule.beatsBothOnEveryPhaseAndPath, false);
  phases["14"] = phase(2, 1, false);
  assert.equal(summarizePhases(phases).rule.beatsBothOnEveryPhase, true);
  assert.equal(summarizePhases(phases).rule.beatsBothOnEveryPhaseAndPath, false);
  phases["14"] = phase(null, 1, null);
  assert.equal(summarizePhases(phases).rule.beatsBothOnEveryPhase, null);
});

test("The best common month maximizes the weakest paired margin and cannot exceed hindsight in each phase", () => {
  const phase = (blind, fixedFive, flexible, a, b, c) => ({
    rules: { blind: { weightedWithinBudgetPercent: blind } },
    choiceCeiling: { weightedFixedFiveBestPercent: fixedFive, weightedOneToFiveBestPercent: flexible },
    staticChoices: [a, b, c].map((edge, i) => ({ month: "2030-0" + (i + 1), lag: 1, edge }))
  });
  const phases = { "01": phase(3, 3, 3, 3, 2, 3), "14": phase(-1, 1, 4, 0, 1, null), "28": phase(1, 2, 4, 3, 0, 3) };
  const result = summarizePhaseCeilings(phases);
  assert.equal(result.fixedFiveWeakestMarginPoints, 0);
  assert.equal(result.flexibleWeakestMarginPoints, 0);
  assert.equal(result.bestCommonMonthAndLag.month, "2030-01");
  assert.equal(result.bestCommonMonthAndLag.weakestJointMarginPoints, 0);
  assert.equal(result.comparableStaticOptions, 2);
  assert.equal(result.theoreticalStaticOptions, 3);
  assert.equal(result.bestCommonMonthAndLag.byDay["14"].vsFirstEligiblePoints, 1);
  phases["28"].staticChoices[0].month = "2030-07";
  assert.throws(() => summarizePhaseCeilings(phases), /same nominal month and lag/);
});

test("Operation headroom compares matched funding phases and does not treat unpriced paths as zero gains", () => {
  const phase = (same, extra, increment) => ({ paths: 4, covered: 4,
    byMaxDelay: { 5: { weightedPossibleEdgePercent: same, positivePaths: 2, withOneAdditionalVisit: {
      10: { weightedEdgePercent: extra, weightedIncrementalEdgePoints: increment, usedPaths: 3 }
    } } } });
  const phases = { "01": phase(0, 1, 1), "14": phase(0.25, 2, 1.75), "28": phase(0.5, 1, 0.5) };
  const audit = summarizePhaseVisitBudget(phases);
  assert.deepEqual(audit.rangeNoAddedDatePercent, [0, 0.5]);
  assert.deepEqual(audit.rangeIncrementalAddedDatePoints, [0.5, 1.75]);
  assert.equal(audit.byDay["01"].pathsUsingNewDate, 3);
  phases["01"].covered = 3;
  assert.equal(summarizePhaseVisitBudget(phases).rangeNoAddedDatePercent, null);
});
