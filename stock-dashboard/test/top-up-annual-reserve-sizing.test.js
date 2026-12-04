const test = require("node:test");
const assert = require("node:assert/strict");
const { splitEligible, startAnnualReserveSizing, compareAnnualSizes } = require("../lib/top-up-annual-reserve-sizing");

test("Both the immediate and delayed portion must meet the minimum and the original visit gate", () => {
  const row = { available: 1000, minimum: 300, pendingBefore: 0 };
  assert.equal(splitEligible(row, 1000, 25), false);
  assert.equal(splitEligible(row, 1000, 75), false);
  assert.equal(splitEligible(row, 1000, 50), true);
  assert.equal(splitEligible({ ...row, minimum: 250 }, 1000, 25), true);
  assert.equal(splitEligible({ ...row, minimum: 250 }, 1000, 75), true);
  assert.equal(splitEligible({ ...row, pendingBefore: 1 }, 1000, 50), false);
  assert.equal(splitEligible({ ...row, available: 950 }, 1000, 50), false);
});

test("A greater reserve can increase the ceiling without beating its own blind control", () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ i, nav: i < 5 ? 100 : 80, headroom: 10000, grossCents: 10000,
    minOrderCents: 100, deposit: i === 0 }));
  const run = startAnnualReserveSizing(1, 10000, { reservePercent: 50, purchaseFeeBps: 0 });
  run.add(0, rows);
  assert.throws(() => run.report(), /partial cutoff path/);
  run.add(1, rows);
  const result = run.report();
  assert.equal(result[25].pathsWithEligibleOffer, 2);
  assert.ok(result[75].weightedFlexibleBestPercent > result[25].weightedFlexibleBestPercent);
  assert.equal(result[75].weightedBlindPercent, result[75].weightedFlexibleBestPercent);
  const plan = { half: { flexibleVsEarliestPercent: 0, blindVsEarliestPercent: 0 }, sizes: result };
  const compared = compareAnnualSizes({ "01": plan, "14": plan, "28": plan });
  assert.equal(compared[75].weakestFlexibleVsAllControlsPoints, 0);
  assert.ok(compared[75].weakestBlindVsHalfAndEarliestPoints > 0);
});
