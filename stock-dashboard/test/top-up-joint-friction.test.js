const assert = require("node:assert/strict");
const test = require("node:test");
const { breakEvenPremium, costExposure, netEdge } = require("../lib/top-up-joint-friction");

test("cross-year orders on the same date count only their net shift and not an extra order day", () => {
  const row = (date, earliestCents, candidateCents) => ({ date, earliestCents, candidateCents, nav: 100 });
  const ledgers = [[row("2030-12-31", 400, 200), row("2031-01-02", 0, 200)],
    [row("2031-01-02", 400, 300), row("2031-01-03", 0, 100)]];
  assert.deepEqual(costExposure(ledgers), { movedUnits: 2, extraDates: 1, unitsPerFlatCent: 0.01, earliestUnits: 8, candidateUnits: 8 });
  assert.throws(() => costExposure([...ledgers, [{ ...ledgers[1][0], nav: 101 }]]), /same NAV/);
});

test("a premium only affects moved units and the computed break-even returns zero", () => {
  const premium = breakEvenPremium(0.05, 0.125);
  assert.ok(Math.abs(netEdge(0.05, 0.125, 0, premium, 0)) < 1e-12);
  assert.equal(netEdge(0.05, 0, 0, 20, 0), 0.05);
  assert.ok(Math.abs(netEdge(0.05, 0, 0.0002, 20, 1) - 0.03) < 1e-12);
  assert.equal(breakEvenPremium(-0.05, 0.125), 0);
  assert.equal(breakEvenPremium(0.05, 0), null);
});
