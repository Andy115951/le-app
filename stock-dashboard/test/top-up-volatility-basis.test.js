const test = require("node:test");
const assert = require("node:assert/strict");
const { orderedIncrements } = require("../lib/top-up-volatility-basis");

test("the relative calendar, capacity, dividend, FX and NAV increments sum to the transfer difference", () => {
  const edges = { nativeNdx: 1, fundCalendarUncapped: -1, ndx: -1, xndx: -0.5, xndxCny: -0.25, fund: -0.75 };
  const deltas = orderedIncrements(edges);
  assert.deepEqual(deltas, { fundCalendar: -2, quotaAndMinimum: 0, dividends: 0.5, fx: 0.25, fundResidual: -0.5 });
  assert.equal(Object.values(deltas).reduce((a, b) => a + b, 0), edges.fund - edges.nativeNdx);
  assert.throws(() => orderedIncrements({ ...edges, xndx: undefined }), /reconcile/);
});
