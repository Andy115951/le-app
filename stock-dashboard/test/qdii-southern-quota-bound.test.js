const assert = require("node:assert/strict");
const test = require("node:test");
const { extremeUnits, boundLot, buildSouthernQuotaBound } = require("../lib/qdii-southern-quota-bound");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const day = (cap, min, nav) => ({ netCapacityCents: cap, minOrderCents: min, nav });

function enumerate(days, total, floor) {
  const values = [];
  function walk(index, left, units) {
    if (index === days.length) { if (!left) values.push(units); return; }
    const { netCapacityCents, minOrderCents, nav } = days[index];
    const required = index === 0 ? floor : 0;
    for (let x = required; x <= Math.min(left, netCapacityCents); x++) {
      if (x === 0 || x >= minOrderCents) walk(index + 1, left - x, units + x / nav);
    }
  }
  walk(0, total, 0);
  return values;
}

test("sliding-range optimization matches brute force for both signs, mandatory orders and stranded cash", () => {
  for (let a = 0; a <= 5; a++) for (let b = 0; b <= 5; b++) for (let min = 1; min <= 4; min++) {
    const days = [day(a, min, 2), day(b, 2, 1.8), day(3, 1, 2.75)];
    for (let total = 0; total < 10; total++) for (let floor = 0; floor <= Math.min(4, total); floor++) {
      const attainable = enumerate(days, total, floor);
      for (const direction of [-1, 1]) {
        const actual = extremeUnits(days, total, floor, direction);
        if (attainable.length === 0) assert.equal(actual, null);
        else assert.ok(Math.abs(actual - (direction > 0 ? Math.max(...attainable) : Math.min(...attainable))) < 1e-10);
      }
    }
  }
});

test("the ceiling keeps the benchmark's spent amount and residual cash even when finishing the budget was feasible", () => {
  const r = boundLot([day(900, 200, 2), day(1000, 200, 1), day(300, 200, 4)], 1000, 900, 1900, 0);
  assert.equal(r.earliestInvestedCents, 900);
  assert.equal(r.constrainedFirstFloorCents, 500);
  assert.equal(r.bestEntryEdgePercent, 94.736842);
  assert.equal(r.bestWithEarlyEdgePercent, 42.105263);
  assert.ok(r.worstEntryEdgePercent < 0);
});

test("a first-day minimum above half can leave no matched allocation other than the first-day all-in", () => {
  const r = boundLot([day(4000, 2500, 2), day(10000, 2500, 1), day(5000, 2500, 3)], 4000, 4000, 6000, 0);
  assert.equal(r.bestEntryEdgePercent, 100);
  assert.equal(r.bestWithEarlyEdgePercent, 0);
});

test("all scenarios price the same NAV windows and replay the same extra lot", () => {
  const market = Array.from({ length: 178 }, (_, i) => ({
    date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100
  }));
  const result = buildSouthernQuotaBound({ market, nav: market.map(({ date }, i) => ({ date, nav: 2 + i / 1000 })),
    from: "2030-03-01", through: market.at(-1).date, protocol });
  assert.equal(result.scenarios.length, 15);
  const firstDates = result.scenarios[0].windows.map((r) => r.from);
  assert.ok(firstDates.length);
  for (const scenario of result.scenarios) {
    assert.deepEqual(scenario.windows.map((r) => r.from), firstDates);
    assert.equal(scenario.rolling.meanPerfectEntryEdgePercent, 0);
    assert.ok(scenario.rolling.meanLocalDipEdgePercent < 0);
    assert.ok(scenario.windows.every((r) => r.principalCents === 4000));
  }
  const narrow = result.scenarios.find(({ grossLimitCents, minOrderCents }) => grossLimitCents === 16000 && minOrderCents === 100);
  const wide = result.scenarios.find(({ grossLimitCents, minOrderCents }) => grossLimitCents === 20000 && minOrderCents === 100);
  assert.equal(narrow.rolling.oneDay.tiedLots, firstDates.length);
  assert.equal(wide.rolling.oneDay.harmfulLots, firstDates.length);
  assert.equal(wide.rolling.oneDay.upperExtraPercent, 0);
  assert.ok(wide.rolling.oneDay.fixedWaitExtraPercent < 0);
});
