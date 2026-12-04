const test = require("node:test");
const assert = require("node:assert/strict");
const { firstPullbackLag } = require("../lib/top-up-pullback-ladder");
const { prepareBlock } = require("../lib/top-up-threshold-search");
const { cadenceInputs, compareCadence } = require("../lib/top-up-shallow-cadence");

function fixture(headroom = Infinity) {
  const start = Date.parse("2030-01-01");
  const days = Array.from({ length: 185 }, (_, i) => ({
    date: new Date(start + i * 86400000).toISOString().slice(0, 10),
    nav: 2 + (i % 19) / 50, headroom, minOrderCents: 100
  }));
  const depths = days.map((_, i) => i % 17 === 1 ? 2 : 0);
  return { days, depths, from: days[0].date, through: days.at(-1).date };
}

test("a threshold touched on a non-check day cannot release the tail overnight", () => {
  const { days, depths } = fixture();
  assert.equal(firstPullbackLag(depths, 0, 1), 1);
  const even = cadenceInputs(days, depths, 2, 0);
  assert.equal(firstPullbackLag(even.visibleDepths, 0, 1), 18);
  assert.equal(even.days[1].headroom, 0);
  assert.equal(days[1].headroom, Infinity);
  assert.deepEqual(even.days.map(({ date }) => date), days.map(({ date }) => date));
});

test("cadence separates the loss of access from the signal on a common daily baseline", () => {
  const { days, depths, from, through } = fixture();
  const study = compareCadence(days, depths, from, through, 4000);
  const control = prepareBlock(days, depths, from, through, 4000);
  assert.equal(study.cadences[0].offsets[0].policies[100].vsDailyEarliestPercent, control.price(100).meanEdgePercent);
  for (const { every, offsets } of study.cadences) {
    assert.equal(offsets.length, every);
    for (const { offset, earliestVsDailyEarliestPercent, policies } of offsets) {
      const { days: capped, visibleDepths } = cadenceInputs(days, depths, every, offset);
      const masked = prepareBlock(capped, visibleDepths, from, through, 4000);
      const directEdges = Object.entries(masked.price(100).phaseEdges).map(([day, pct]) =>
        100 * (masked.earliestValues()[day] * (1 + pct / 100) / control.earliestValues()[day] - 1));
      const expected = directEdges.reduce((sum, x) => sum + x, 0) / directEdges.length;
      assert.ok(Math.abs(policies[100].vsDailyEarliestPercent - expected) < 1e-10);
      assert.ok(Math.abs(policies[100].vsDailyEarliestPercent - earliestVsDailyEarliestPercent - policies[100].timingOnDailyBaselinePoints) < 1e-10);
    }
  }
});

test("cadence summaries do not drop offsets where the same principal could not settle", () => {
  const { days, depths, from, through } = fixture(500);
  const report = compareCadence(days, depths, from, through, 4000);
  const daily = report.cadences.find(({ every }) => every === 1);
  const sparse = report.cadences.find(({ every }) => every === 5);
  assert.equal(daily.summary[100].pricedOffsets, 1);
  assert.equal(sparse.summary[100].totalOffsets, 5);
  assert.ok(sparse.summary[100].pricedOffsets < 5);
  assert.equal(sparse.summary[100].acrossOffsetMeansVsOwnEarliestPercent, null);
});
