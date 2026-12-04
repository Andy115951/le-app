const test = require("node:test");
const assert = require("node:assert/strict");
const { pickBestDistinctMonths, scoreCashPath, startAnnualTwoQuarterAudit } = require("../lib/top-up-two-quarter-waits");

const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
const plan = (closeCapacity = 10000) => Array.from({ length: 30 }, (_, i) => ({
  i, deposit: i % 10 === 0, nav: i % 10 === 5 ? 75 : 100,
  headroom: i % 10 === 5 ? closeCapacity : 10000, grossCents: i % 10 === 5 ? closeCapacity : 10000, minOrderCents: 100
}));

test("The hindsight split selects two different nominal funding months or abstains", () => {
  const picks = pickBestDistinctMonths([[1, 3, 2], [0, -4], [null, 1], [null, null]], 2);
  assert.deepEqual(picks, [{ index: 0, lag: 2, edge: 3 }, { index: 2, lag: 2, edge: 1 }]);
});

test("The distinct local windows match the full queue and the signal stops at its second real trigger", () => {
  const observed = [];
  const report = scoreCashPath(plan(), 10000, protocol, ({ i }) => {
    observed.push(i);
    return true;
  });
  assert.deepEqual(observed, [0, 10]);
  assert.equal(report.quarterOracleWaits, 2);
  assert.equal(report.quarterSignal, report.quarterBlind);
  assert.ok(report.quarterOracle < report.halfOracle);

  const tight = scoreCashPath(plan(3000), 10000, protocol, () => true);
  assert.equal(tight.halfBlind, null);
  assert.equal(tight.halfOracle, 0);
  assert.ok(tight.quarterOracle > 0);
});

test("The two-quarter audit refuses an incomplete set of cutoff paths", () => {
  const audit = startAnnualTwoQuarterAudit(["2030-01", "2030-02", "2030-03"], 10000, protocol,
    { pick: () => ({ fittedPrice: false }) });
  audit.add(0, plan());
  assert.throws(() => audit.report(), /all original cutoff paths/);
  for (let mask = 1; mask < 8; mask++) audit.add(mask, plan());
  assert.equal(audit.report().quarterSignal, 0);
  assert.ok(audit.report().signalVsStrongerControlPoints < 0);
});
