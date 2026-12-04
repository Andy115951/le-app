const assert = require("node:assert/strict");
const test = require("node:test");
const { fitOutcomeControls, scoreActionControl, replayActionControls } = require("../lib/nq-price-only-action-control");

test("a frequently best release can still have a negative expected edge", () => {
  const rows = [1, 1, -5].map((edge, i) => ({
    date: `${2040 + i}-01-01`, x: [0], y: [0, edge, -10, -10, -10, -10]
  }));
  const { payoff, topAction } = fitOutcomeControls(rows);
  assert.ok(topAction.intercepts[1] > topAction.intercepts[0]);
  assert.ok(payoff.intercepts[1] < payoff.intercepts[0]);
  assert.deepEqual(topAction.trainingYears, payoff.trainingYears);
});

test("oracle hits and terminal gain remain separate, and a wait can be restored", () => {
  const lots = [[100, 102], [100, 99], [100, 110]].map((values) => ({ values }));
  const matrix = { lots, score: (choices) => ({
    edgeVsEarliestPercent: (choices.reduce((sum, lag, i) => sum + lots[i].values[lag], 0) / 300 - 1) * 100
  }) };
  const chosen = scoreActionControl(matrix, [1, 1, 0]);
  assert.equal(chosen.oracleHits, 1);
  assert.ok(chosen.capturedOracleFraction > 0 && chosen.capturedOracleFraction < 0.1);
  assert.ok(chosen.worstCancelOneWaitPercent < 0);
});

test("training must finish strictly before any scored arrival", () => {
  const plan = Array.from({ length: 7 }, (_, i) => ({ i, date: `2040-01-0${i + 1}`, deposit: i === 0,
    headroom: 100, minOrderCents: 1, nav: 1 }));
  const protocol = { budgetCents: 100, reservePercent: 50, purchaseFeeBps: 0 };
  const models = { fits: [{ from: "2039-01-01", through: plan[0].date }],
    featureAt: () => { throw new Error("future training reached features"); } };
  assert.throws(() => replayActionControls(plan, protocol, models), /settled before/);
});
