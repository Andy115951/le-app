const test = require("node:test");
const assert = require("node:assert/strict");
const { annualChoiceMenu, annualStaticActionScores, summarizeAnnualChoiceMenus } = require("../lib/top-up-annual-choice-ceiling");

const sale = (edge, compatible = true) => ({ edge, shape: { compatible } });
const offers = (...eligible) => eligible.map((flag) => ({ eligible: flag }));

test("The hindsight menu only chooses eligible, settled, compatible waits or earliest execution", () => {
  const menu = annualChoiceMenu(offers(true, false, true), (i, lag) => {
    assert.notEqual(i, 1);
    if (i < 0) return sale(0);
    if (i === 0) return lag === 5 ? sale(-2) : sale(null);
    return lag === 1 ? sale(5) : lag === 5 ? sale(2) : sale(12, false);
  }, 5);
  assert.deepEqual(menu.bestFixed, { edge: 2, receipt: 2, lag: 5 });
  assert.deepEqual(menu.bestFlexible, { edge: 5, receipt: 2, lag: 1 });
  assert.equal(menu.blindFixed, 0);
  assert.equal(menu.requested, 10);
  assert.equal(menu.rejected, 7);

  const lossOnly = annualChoiceMenu(offers(true), (i) => sale(i < 0 ? 0 : -1), 5);
  assert.equal(lossOnly.bestFixed.receipt, -1);
  assert.equal(lossOnly.bestFlexible.receipt, -1);
  assert.equal(annualChoiceMenu(offers(true), () => sale(null), 5), null);
});

test("The blind control waits on the same paths as the rule and averages legal fixed waits", () => {
  const menu = annualChoiceMenu(offers(true, true), (i, lag) => sale(i < 0 ? 0 : i === 0 ? -2 : lag === 5 ? 4 : 8), 5);
  const lanes = [{ weight: 1, menu }, { weight: 3, menu }];
  const profiles = { signal: [{ ...sale(-2), selected: 0 }, { ...sale(0), selected: -1 }] };
  const result = summarizeAnnualChoiceMenus(lanes, profiles, ["2030-01", "2030-02"]);
  assert.equal(result.weightedFixedFiveBestPercent, 4);
  assert.equal(result.weightedOneToFiveBestPercent, 8);
  assert.equal(result.weightedExtraLagChoicePoints, 4);
  assert.deepEqual(result.fixedFiveBestReceiptMonths, { "2030-02": 2 });
  assert.deepEqual(result.ruleAttribution.signal, {
    matchedPaths: 2, signalBeatsCountMatchedBlindPaths: 0, signalLosesToCountMatchedBlindPaths: 1,
    weightedRuleEdgePercent: -0.5, weightedCountMatchedBlindPercent: 0.25, weightedSignalVsBlindPoints: -0.75,
    weightedGapToBestFixedFivePoints: 4.5
  });
  assert.throws(() => summarizeAnnualChoiceMenus(lanes, { signal: [{ ...sale(4), selected: 0 }, profiles.signal[1]] }, []),
    /scored fixed wait/);

  lanes[1] = { weight: 3, menu: null };
  const partial = summarizeAnnualChoiceMenus(lanes, profiles, ["2030-01", "2030-02"]);
  assert.equal(partial.weightedFixedFiveBestPercent, null);
  assert.equal(partial.ruleAttribution.signal.weightedRuleEdgePercent, null);
});

test("A pre-selected month abstains when unavailable but cannot silently discard a failed execution", () => {
  const a = annualChoiceMenu(offers(true, false), (i, lag) => sale(i < 0 ? 0 : lag === 1 ? 4 : null), 2, true);
  const b = annualChoiceMenu(offers(false, true), (i) => sale(i < 0 ? 0 : 1), 2, true);
  const result = annualStaticActionScores([{ weight: 1, menu: a }, { weight: 3, menu: b }], ["2030-01", "2030-02"], 2);
  assert.deepEqual(result, [
    { month: "2030-01", lag: 1, edge: 1 }, { month: "2030-01", lag: 2, edge: null },
    { month: "2030-02", lag: 1, edge: 0.75 }, { month: "2030-02", lag: 2, edge: 0.75 }
  ]);
  assert.equal(annualStaticActionScores([{ weight: 1, menu: null }], ["2030-01"], 2), null);
});
