const assert = require("node:assert/strict");
const { test } = require("node:test");
const { fillActivity, compareSizingPaths } = require("../lib/top-up-five-day-tail-sizing");

function queue(n) {
  const rows = Array.from({ length: n }, (_, index) => ({ index, nav: 1, headroom: 200, minOrderCents: 100 }));
  return { rows, deposits: [rows[0]], endIndex: rows.length - 1, budgetCents: 800 };
}

test("counts actual moved orders rather than model instructions or NAV changes", () => {
  const input = queue(10);
  const audit = (reservePercent) => fillActivity({ ...input, protocol: { reservePercent, purchaseFeeBps: 0 } });
  assert.deepEqual(audit(50), { status: "priced", lots: 1, changed: { waitOne: 0, waitFive: 1 },
    shiftedPrincipalPercent: { waitOne: 0, waitFive: 50 } });
  assert.deepEqual(audit(75).shiftedPrincipalPercent, { waitOne: 0, waitFive: 75 });
  assert.deepEqual(audit(100).shiftedPrincipalPercent, { waitOne: 25, waitFive: 100 });
});

test("an immature delayed fill is not counted as a successful change", () => {
  assert.deepEqual(fillActivity({ ...queue(6), protocol: { reservePercent: 100, purchaseFeeBps: 0 } }),
    { status: "unmatched_principal" });
});

test("the frozen half-fit control does not get the retrained release dates", () => {
  const half = { checkpoint: [5], priceDirect: [1], volDirect: [2] };
  const refit = { checkpoint: [0], priceDirect: [3], volDirect: [4] };
  assert.deepEqual(compareSizingPaths(50, refit), refit);
  assert.deepEqual(compareSizingPaths(75, refit, half),
    { ...refit, halfFitCheckpoint: [5], halfFitPrice: [1], halfFitVol: [2] });
});
