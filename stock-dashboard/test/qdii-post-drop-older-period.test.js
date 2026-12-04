const assert = require("node:assert/strict");
const test = require("node:test");
const { buildQdiiPostDropOlderPeriod } = require("../lib/qdii-post-drop-older-period");

function fixture() {
  const market = [], gross = [], rows = [];
  const from = "2030-01-01", through = "2031-02-28";
  for (let t = Date.UTC(2029, 11, 30); t <= Date.parse(through); t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10);
    market.push({ date, adjustedClose: date === "2029-12-30" ? 100 : 98 });
    gross.push({ date, adjustedClose: date === "2030-01-02" ? 12 : 10 });
    const nav = date === "2030-01-02" ? 8 : 10;
    rows.push({ date, unitNav: nav, cumulativeNav: nav });
  }
  return { from, through, market, gross, rawNav: { from: rows[0].date, through, rows, distributions: [] } };
}

test("identical signals and fills can give opposite relative edges on fund and index prices", () => {
  const { scenarios } = buildQdiiPostDropOlderPeriod(fixture());
  const unlimited = scenarios[0].horizons[0];
  assert.deepEqual(unlimited.uniqueFundingTriggerDates, ["2030-01-01"]);
  assert.equal(unlimited.disjoint.count, 1);
  assert.equal(unlimited.disjoint.differentSignsVsEarliest, 1);
  assert.ok(unlimited.disjoint.fundMeanVsEarliestPercent > 0);
  assert.ok(unlimited.disjoint.indexMeanVsEarliestPercent < 0);
  const constrained = scenarios[2].horizons[0];
  assert.ok(constrained.disjoint.count > 0);
  assert.equal(constrained.disjoint.fundMeanVsEarliestPercent, 0);
  assert.equal(constrained.disjoint.indexMeanVsEarliestPercent, 0);
});

test("unexpected missing quotes and spurious exclusions fail before any alternative window is scored", () => {
  const input = fixture();
  const date = "2030-08-06";
  assert.throws(() => buildQdiiPostDropOlderPeriod({ ...input, excludedSessionDates: [date] }), /review/);
  const gross = input.gross.filter((row) => row.date !== date);
  assert.throws(() => buildQdiiPostDropOlderPeriod({ ...input, gross }), /2030-08-06/);
  const reviewed = buildQdiiPostDropOlderPeriod({ ...input, gross, excludedSessionDates: [date] });
  assert.deepEqual(reviewed.excludedSessionDates, [date]);
  assert.throws(() => buildQdiiPostDropOlderPeriod({ ...input, through: "2031-03-01" }), /terminal date/);
});
