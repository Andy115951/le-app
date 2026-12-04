const test = require("node:test");
const assert = require("node:assert/strict");
const { replayCapacityTiming, feeHeadroom } = require("../lib/top-up-pullback-capacity");

const dateMs = Date.parse("2030-01-01");
const dayMs = 86400000;
function paths(headroom) {
  const rows = Array.from({ length: 32 }, (_, i) => ({
    date: new Date(dateMs + i * dayMs).toISOString().slice(0, 10),
    nav: i === 0 ? 1 : i === 1 ? 0.92 : i === 2 ? 1.1 : 1.2, minOrderCents: 100, headroom
  }));
  const depths = rows.map((_, i) => i === 1 ? 8 : i === 2 ? 12 : 0);
  return { rows, depths, lot: 1200, schedules: [{ index: 0 }] };
}

test("compare six models on identical principal and decompose the effect of switching two factors", () => {
  const result = replayCapacityTiming(paths(400));
  assert.equal(result.status, "scored");
  assert.equal(result.datedEarliest.investedCents, result.total);
  assert.equal(result.expandedEarliest.overflowCents, 800);
  assert.equal(result.earliestCashDaysSaved, 1);
  for (const row of Object.values(result.factors)) {
    assert.ok(Math.abs(result.capacityAtEarliestPoints + row.timingAtDatedCapacityPoints +
      row.capacityTimingInteractionPoints - row.combinedVsDatedEarliestPoints) < 1e-10);
    assert.equal(row.expanded.investedCents, result.total);
  }
});

test("unused extra capacity is not a return assumption and unfunded models are not scored", () => {
  const large = replayCapacityTiming(paths(30000));
  assert.equal(large.capacityAtEarliestPoints, 0);
  assert.equal(large.feeLimitOnEarliestIncrementalCapacity.status, "no_incremental_capacity_used");
  const blocked = replayCapacityTiming(paths(0));
  assert.equal(blocked.status, "unmatched_principal");
  assert.equal(blocked.capacityAtEarliestPoints, null);
  assert.equal(blocked.factors[10].capacityWhileTimingPoints, null);
  const repeated = paths(500);
  assert.throws(() => replayCapacityTiming({ ...repeated, schedules: [{ index: 0 }, { index: 0 }] }), /unique/);
});

test("a surcharge applies only to the marked portion that exceeded original capacity", () => {
  const up = feeHeadroom({ value: 160, overflowMarked: 40 }, { value: 150 });
  assert.equal(up.status, "estimated");
  assert.ok(Math.abs(up.maxSurchargeBps - 10000 / 3) < 1e-9);
  assert.equal(feeHeadroom({ value: 149, overflowMarked: 40 }, { value: 150 }).status, "no_positive_capacity_edge");
});
