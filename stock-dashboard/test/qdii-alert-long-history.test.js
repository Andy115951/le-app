const test = require("node:test");
const assert = require("node:assert/strict");
const { longAlertHistory } = require("../lib/qdii-alert-long-history");

function fixture({ start = "2019-04-01", initialAlertAt = 5, from = "2019-04-01" } = {}) {
  const first = Date.parse(start);
  const dateAt = (offset) => new Date(first + offset * 86400000).toISOString().slice(0, 10);
  const through = dateAt(84);
  const market = Array.from({ length: 90 }, (_, j) => {
    const i = j - 5;
    const adjustedClose = i < initialAlertAt ? 100 : i === initialAlertAt + 2 ? 79 :
      i < initialAlertAt + 12 ? 89 : 95;
    return { date: dateAt(i), adjustedClose };
  });
  const exDate = dateAt(14);
  const rows = market.map(({ date }) => ({ date, unitNav: date < exDate ? 2 : 1.75, cumulativeNav: 2 }));
  const history = { from: rows[0].date, through, rows, distributions: [{ date: exDate, cashPerUnit: 0.25 }] };
  return { history, market, from, through };
}

test("reconcile the NAV distributions and keep the simulated cap distinct from published terms", () => {
  const report = longAlertHistory(fixture());
  const small = report.scenarios[0].lots[4000];
  assert.equal(report.navAudit.appliedDistributions, 1);
  assert.deepEqual(report.excludedUsCloseDates, ["2019-04-19"]);
  assert.equal(report.modeledDealingDays, 84);
  assert.equal(small.periods.priorToSouthern.pairedAcrossCapacity, 1);
  assert.equal(small.periods.overlappingSouthernEra.pairedAcrossCapacity, 0);
  assert.equal(small.hindsightOnly.uncapped.meanBestAvailableEdgePercent, 0);
  assert.ok(small.hypothetical);
  assert.equal(small.announced, undefined);
  assert.equal(small.uncapped.wait20.lowFromPrincipalImprovementPoints, 0);
});

test("reject a missing full month or an endpoint that would lose a joint day", () => {
  const input = fixture();
  const market = input.market.filter(({ date }) => !date.startsWith("2019-05"));
  assert.throws(() => longAlertHistory({ ...input, market }), /contiguous/);
  assert.throws(() => longAlertHistory({ ...input, market: input.market.slice(0, -1) }), /endpoint/);
});

test("discard observations that straddle the cutoff from both vintage cohorts", () => {
  const input = fixture({ start: "2024-03-01", from: "2024-03-01", initialAlertAt: 27 });
  const report = longAlertHistory(input);
  const cohort = report.scenarios[0].lots[4000];
  assert.equal(cohort.pairedAcrossCapacity, 1);
  assert.equal(cohort.periods.priorToSouthern.pairedAcrossCapacity, 0);
  assert.equal(cohort.periods.overlappingSouthernEra.pairedAcrossCapacity, 0);
});
