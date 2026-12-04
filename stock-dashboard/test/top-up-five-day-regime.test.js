const assert = require("node:assert/strict");
const test = require("node:test");
const { evaluateFiveDayRegime, fitLag, learnFiveDayRegime, scoreFiveDayRegime, trailingDirection } = require("../lib/top-up-five-day-regime");

const protocol = { budgetCents: 400, reservePercent: 50, purchaseFeeBps: 0 };
const syntheticDate = (year, n) => new Date(Date.UTC(year, 0, n + 1)).toISOString().slice(0, 10);

function block(year, decline) {
  return Array.from({ length: 24 }, (_, lot) => {
    const label = lot % 2 ? "down" : "notDown";
    const navs = label === "down" ? [10, 12, 12, 12, 12, decline ? 5 : 12] : [10, 12, 12, 12, 12, 12];
    return navs.map((nav, j) => ({ i: lot * 6 + j, date: syntheticDate(year, lot * 6 + j),
      deposit: j === 0, label, nav, headroom: 400 }));
  }).flat();
}

test("the direction uses exactly five preceding market returns, not the funding-day close", () => {
  const market = [100, 120, 121, 120, 120, 110, 90, 200].map((adjustedClose, i) => ({
    adjustedClose, date: syntheticDate(2030, i)
  }));
  const direction = trailingDirection(market);
  assert.equal(direction({ date: market[6].date, priorCloseDate: market[5].date }), "notDown");
  assert.equal(direction({ date: market[7].date, priorCloseDate: market[6].date }), "down");
  assert.throws(() => direction({ date: market[6].date, priorCloseDate: market[6].date }), /strictly before/);
  assert.throws(() => direction({ date: market[5].date, priorCloseDate: market[4].date }), /five complete/);
});

test("lag fitting stays at earliest with sparse or losing groups and chooses shorter ties", () => {
  const sample = (n, values) => Array.from({ length: n }, () => ({ values }));
  assert.deepEqual(fitLag(sample(11, [100, 200, 900, 300, 900, 400])), { lots: 11, lag: 0, trainingEdgePercent: null });
  assert.equal(fitLag(sample(12, [100, 99, 900, 95, 900, 90])).lag, 0);
  assert.equal(fitLag(sample(12, [100, 120, 900, 120, 900, 120])).lag, 1);
});

test("holdout price changes affect the score, not the learned policy or deposited principal", () => {
  const training = block(2030, true);
  const evaluate = (plan) => evaluateFiveDayRegime(training, plan, ({ label }) => label, protocol);
  const initial = evaluate(block(2031, false));
  const revised = evaluate(block(2031, true));
  assert.deepEqual(initial.fit, revised.fit);
  assert.equal(initial.fit.down.lag, 5);
  assert.equal(initial.fit.notDown.lag, 0);
  assert.equal(initial.fit.all.lag, 5);
  assert.equal(initial.holdoutPrincipalCents, 9600);
  assert.deepEqual(initial.policies.regime.lagCounts, { 0: 12, 1: 0, 3: 0, 5: 12 });
  assert.ok(initial.policies.regime.edgeVsEarliestPercent < 0);
  assert.ok(revised.policies.regime.edgeVsEarliestPercent > 0);
  assert.throws(() => evaluate(block(2030, true)), /must end before/);
});

test("the same learned policy can score both funds and omitting one wait leaves its principal invested", () => {
  const direction = ({ label }) => label;
  const fit = learnFiveDayRegime(block(2030, true), direction, protocol);
  const negative = scoreFiveDayRegime(fit, block(2031, false), direction, protocol, { auditOmissions: true });
  const positive = scoreFiveDayRegime(fit, block(2031, true), direction, protocol, { auditOmissions: true });
  assert.deepEqual(negative.fit, positive.fit);
  assert.equal(negative.holdoutPrincipalCents, positive.holdoutPrincipalCents);
  const a = negative.policies.regime, b = positive.policies.regime;
  assert.ok(Math.abs(a.omitOneWaitRangePercent[0] - a.edgeVsEarliestPercent * 11 / 12) < 1e-10);
  assert.ok(Math.abs(b.omitOneWaitRangePercent[1] - b.edgeVsEarliestPercent * 11 / 12) < 1e-10);
});
