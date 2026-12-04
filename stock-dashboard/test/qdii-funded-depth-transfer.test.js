const assert = require("node:assert/strict");
const test = require("node:test");
const { studyDeepRuleTransfer, scoreDeepRule, studyDeepRoundWalk, scoreRoundBalancedRule,
  studyDeepSelectionReference } = require("../lib/qdii-funded-depth-transfer");

function lane(year, gains) {
  const episode = year + "-01-03";
  const fills = (base, gain) => [{ base, gain: 0 }, { base, gain }];
  const menus = gains.map((gain, index) => ({ episode, nominal: year + "-0" + (index + 1) + "-28",
    firstOpening: year + "-0" + (index + 1) + "-28", labelReady: year + "-05-01",
    timely: fills(100, gain), late: fills(110, gain / 2),
    timelyState: { depth20: false, drop2: index === 0 }, lateState: { depth20: false, drop2: false } }));
  return { lags: [0, 1], menus, mark: year + "-05-01", replay: ({ choose, missed, omitted }) => {
    const values = menus.map((row) => {
      const isLate = row.nominal === missed;
      return (isLate ? row.late : row.timely)[row.episode === omitted ? 0 : choose(isLate ? row.lateState : row.timelyState, row.episode)];
    });
    return 100 * values.reduce((sum, row) => sum + row.gain, 0) / values.reduce((sum, row) => sum + row.base, 0);
  } };
}

test("A late receipt reevaluates its observable gate and does not reuse its on-time release", () => {
  const rule = { gate: "drop2", whenTrue: 1, whenFalse: 0 };
  const out = scoreDeepRule(lane("2030", [4, -8]), rule, true);
  assert.equal(out.onTime.edgePercent, 2);
  assert.equal(out.atMostOneMiss.missed, "2030-01-28");
  assert.equal(out.atMostOneMiss.edgePercent, 0);
  assert.equal(out.atMostOneMissAndOneRoundRevert.edgePercent, 0);
});

test("Round-walk selection uses at least three earlier rounds and never labels a decision with same-day outcomes", () => {
  const earlier = ["2028", "2029", "2030"].map((year) => lane(year, [4, -8]));
  const next = lane("2031", [-4, 8]);
  const lateLabel = { ...lane("2030", [-500, 800]).menus[0], labelReady: next.menus[0].firstOpening };
  const future = { ...next.menus[0], labelReady: "2031-03-01" };
  const history = { lags: [0, 1], menus: [...earlier.flatMap(({ menus }) => menus), lateLabel, future] };
  const out = studyDeepRoundWalk(history, { rmb: next });
  assert.equal(out.rounds[0].trainingRounds.length, 3);
  assert.equal(out.rounds[0].trainingMonths, 6);
  assert.equal(out.rounds[0].latestTrainingMark, "2030-05-01");
  assert.equal(out.rounds[0].selected.onTime.rule.name, "drop2_1_0");
  assert.equal(out.validation.onTime.weakestValidation.onTime, -2);
  const tooFew = studyDeepRoundWalk({ ...history, menus: history.menus.filter(({ episode }) => !episode.startsWith("2028")) }, { rmb: next });
  assert.equal(tooFew.rounds[0].selected.onTime.rule.name, "fixed0");
});

test("Choose only on completed earlier labels and report a losing later transfer without refitting", () => {
  const earlier = lane("2030", [4, -8]), later = lane("2031", [-4, 8]);
  const out = studyDeepRuleTransfer(earlier, { rmb: later }, "2031-01-01");
  assert.equal(out.candidates, 6);
  assert.equal(out.fixedOnly.onTime.rule.name, "fixed0");
  assert.equal(out.fixedOrGated.onTime.rule.name, "drop2_1_0");
  assert.equal(out.fixedOrGated.onTime.weakestValidation.onTime, -2);
  assert.equal(out.fixedOrGated.atMostOneMiss.rule.name, "fixed0");
  assert.equal(studyDeepRuleTransfer({ ...earlier, mark: "2031-01-01" }, { rmb: later }, "2031-01-01").status,
    "training_and_validation_not_aligned");
  later.menus[0].episode = earlier.menus[0].episode;
  assert.equal(studyDeepRuleTransfer(earlier, { rmb: later }, "2031-01-01").status, "shared_drawdown_rounds");
});

test("Round balancing gives unequal receipt counts equal weight without applying a miss to every round", () => {
  const a = lane("2028", [4, 4, 4]), b = lane("2029", [-20]);
  const both = { ...a, menus: [...a.menus, ...b.menus] };
  const rule = { gate: null, whenTrue: 1, whenFalse: 1 };
  assert.equal(scoreDeepRule(both, rule).onTime.edgePercent, -2);
  const out = scoreRoundBalancedRule(both, rule);
  assert.deepEqual(out.groups.map(({ receipts }) => receipts), [3, 1]);
  assert.equal(out.onTime.edgePercent, -8);
  assert.equal(out.atMostOneMiss.edgePercent, (100 * 10 / 310 - 20) / 2);
  assert.equal(out.atMostOneMissAndOneRoundRevert.edgePercent, -10);
  assert.equal(out.atMostOneMissAndOneRoundRevert.omitted, a.menus[0].episode);
});

test("Selection reference freezes the early rule on later matched receipts and rejects mismatches", () => {
  const early = lane("2030", [4, -8]);
  const later = { index: lane("2031", [-4, 8]), fund: lane("2031", [-8, 16]) };
  const split = "2031-01-01";
  const out = studyDeepSelectionReference(early, later, split);
  assert.equal(out.status, "historical_sign_symmetry_reference_only");
  assert.equal(out.authorizesChange, false);
  assert.equal(out.fixedOrGated.training.selectedRule, "drop2_1_0");
  assert.deepEqual(out.fixedOrGated.lockedValidation.observedByValuation, { index: -2, fund: -4 });
  assert.equal(out.fixedOrGated.lockedValidation.patterns, 2);
  assert.equal(studyDeepSelectionReference({ ...early, mark: split }, later, split).status,
    "training_and_validation_not_aligned");
  later.fund.menus[0].nominal = "2031-01-29";
  assert.equal(studyDeepSelectionReference(early, later, split).status, "unmatched_validation_rounds");
});
