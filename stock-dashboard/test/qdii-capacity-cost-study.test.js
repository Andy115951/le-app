const assert = require("node:assert/strict");
const test = require("node:test");
const { buildQdiiCapacityCostStudy } = require("../lib/qdii-capacity-cost-study");

function example() {
  const days = Array.from({ length: 750 }, (_, i) => ({
    date: new Date(Date.UTC(2030, 0, 1 + i)).toISOString().slice(0, 10), nav: 1
  }));
  return { days, priceBasis: "commonProxy", principalCents: 60_000, evaluationStart: days[0].date,
    evaluationEnd: days.at(-1).date, syntheticFeeComparison: true,
    terms: [{ id: "narrow", dailyCapCents: 1000, minOrderCents: 100, purchaseFeeBps: 0, annualExtraFeeBps: 0 },
      { id: "wide", dailyCapCents: 20_000, minOrderCents: 100, purchaseFeeBps: 0, annualExtraFeeBps: 10,
        serviceFeeMaxDays: 365 }] };
}

test("paired routes respect daily headroom and have the same principal even when they buy at different times", () => {
  const input = example();
  input.terms[0].ordinaryCentsByDate = { [input.evaluationStart]: 1000 };
  const report = buildQdiiCapacityCostStudy(input);
  const { outcomes } = report.events[0];
  assert.equal(outcomes.narrow.daysToComplete, 61);
  assert.equal(outcomes.narrow.orderDays, 60);
  assert.equal(outcomes.wide.daysToComplete, 3);
  assert.equal(outcomes.wide.weightedWaitDays, 1);
  assert.equal(outcomes.narrow.filledCents, outcomes.wide.filledCents);
  assert.equal(report.disjoint.samples, 1); // A second window would share the first window's mark or be immature.
});

test("the one-year modeled fee cap differs from a continuing annual fee over five and ten years", () => {
  const input = example();
  const atFlat = (options) => buildQdiiCapacityCostStudy(options).feeAndDriftScenarios[0].horizons;
  assert.deepEqual(atFlat(input), [{ years: 5, challengerDeltaPercent: -0.1 }, { years: 10, challengerDeltaPercent: -0.1 }]);
  input.terms[1].serviceFeeMaxDays = null;
  const uncapped = atFlat(input);
  assert.ok(uncapped[1].challengerDeltaPercent < uncapped[0].challengerDeltaPercent);
  assert.ok(uncapped[0].challengerDeltaPercent < -0.49);
  assert.ok(uncapped[1].challengerDeltaPercent < -0.99);
});

test("fund-class NAV is compared directly and cannot be charged embedded service fees twice", () => {
  const input = example();
  input.days = input.days.map(({ date }) => ({ date, navByClass: { narrow: 2, wide: 1 } }));
  input.priceBasis = "classNav";
  input.syntheticFeeComparison = false;
  assert.throws(() => buildQdiiCapacityCostStudy(input), /charged recurring fees twice/);
  input.terms[1].annualExtraFeeBps = 0;
  const report = buildQdiiCapacityCostStudy(input);
  assert.equal(report.disjoint.meanChallengerDeltaPercent, 0);
  assert.equal(report.events[0].outcomes.wide.terminalCents, 60_000);
});

test("closed capacity and minimum orders leave visible uninvested cash, not fictional units", () => {
  const input = example();
  input.terms[1].dailyCapCents = 99;
  for (let i = 0; i < input.days.length; i++) input.days[i].nav = 1 + i / 100;
  const { outcomes } = buildQdiiCapacityCostStudy(input).events[0];
  assert.equal(outcomes.wide.uninvestedCents, 60_000);
  assert.equal(outcomes.wide.daysToComplete, null);
  assert.equal(outcomes.wide.terminalCents, 60_000);
  assert.ok(outcomes.narrow.terminalCents > outcomes.wide.terminalCents);
});

test("a calendar fee change applies to earlier and later fills without charging uninvested cash", () => {
  const input = example();
  const wide = input.terms[1];
  wide.serviceFeeMaxDays = null;
  wide.annualExtraFeeBps = 1;
  wide.serviceFeeSchedule = [{ effectiveOn: "2030-01-02", annualFeeBps: 10 }];
  const [{ outcomes, mark }] = buildQdiiCapacityCostStudy(input).events;
  assert.equal(mark, "2031-01-01");
  const expected = 20_000 * (0.9999 ** (1 / 365) * 0.999 ** (364 / 365) +
    0.999 ** (364 / 365) + 0.999 ** (363 / 365));
  assert.ok(Math.abs(outcomes.wide.terminalCents - expected) < 1e-8);
  assert.equal(outcomes.wide.daysToComplete, 3);
  assert.equal(outcomes.wide.filledCents, outcomes.narrow.filledCents);
});

test("the rate change is inactive at the mark and supports multiple earlier effective dates", () => {
  const input = example();
  const wide = input.terms[1];
  wide.serviceFeeMaxDays = null;
  wide.annualExtraFeeBps = 0;
  wide.serviceFeeSchedule = [{ effectiveOn: "2029-12-31", annualFeeBps: 10 },
    { effectiveOn: "2030-01-01", annualFeeBps: 0 }, { effectiveOn: "2031-01-01", annualFeeBps: 500 }];
  const [{ outcomes }] = buildQdiiCapacityCostStudy(input).events;
  assert.equal(outcomes.wide.terminalCents, input.principalCents);
});

test("calendar fee scenarios require ordered unique dates and never re-charge observed NAVs", () => {
  const input = example();
  const wide = input.terms[1];
  const change = { effectiveOn: "2030-06-01", annualFeeBps: 10 };
  wide.serviceFeeSchedule = [change];
  assert.throws(() => buildQdiiCapacityCostStudy(input), /Invalid capacity\/fee terms/);
  wide.serviceFeeMaxDays = null;
  wide.serviceFeeSchedule = [change, change];
  assert.throws(() => buildQdiiCapacityCostStudy(input), /Invalid capacity\/fee terms/);
  wide.serviceFeeSchedule = [change];
  wide.annualExtraFeeBps = 0;
  input.priceBasis = "classNav";
  input.syntheticFeeComparison = false;
  input.days = input.days.map(({ date }) => ({ date, navByClass: { narrow: 1, wide: 1 } }));
  assert.throws(() => buildQdiiCapacityCostStudy(input), /charged recurring fees twice/);
});

test("the synthetic start date places calendar changes relative to the modeled fills", () => {
  const input = example();
  input.terms[1].serviceFeeMaxDays = null;
  input.terms[1].annualExtraFeeBps = 0;
  input.terms[1].serviceFeeSchedule = [{ effectiveOn: "2031-01-01", annualFeeBps: 10 }];
  const atFlat = (start) => buildQdiiCapacityCostStudy({ ...input, syntheticStartDate: start }).feeAndDriftScenarios[0].horizons[0];
  assert.ok(atFlat("2030-01-01").challengerDeltaPercent > atFlat("2031-01-02").challengerDeltaPercent + 0.09);
  assert.throws(() => buildQdiiCapacityCostStudy({ ...input, syntheticFeeComparison: false, syntheticStartDate: "2030-01-01" }),
    /Invalid paired capacity study parameters/);
});
