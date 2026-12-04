const assert = require("node:assert/strict");
const test = require("node:test");
const { KNOWN } = require("../lib/top-up-shortlist-comparison");
const { auditShortlistPrecision, circularLongRunScale, precisionForEffects } = require("../lib/top-up-shortlist-precision");

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10);

test("precision uses circular centered block dispersion and is invariant to a constant return shift", () => {
  assert.equal(circularLongRunScale([1, -1, 1, -1], 1), 1);
  near(circularLongRunScale([1, -1, 1, -1], 3), 1 / Math.sqrt(3));
  near(circularLongRunScale([2, 0, 2, 0], 3), 1 / Math.sqrt(3));
  assert.equal(circularLongRunScale([0, 0, 0, 0], 3), 0);
  assert.throws(() => circularLongRunScale([1, 2, 3], 3), /finite contiguous/);
});

test("planning applies percentage-point to basis-point conversion and square root sample scaling", () => {
  const z = 1.644853626951;
  const a = precisionForEffects(0.2, 25, z), b = precisionForEffects(0.2, 100, z);
  near(a.detectableShiftBps, 20 * (z + 0.841621233573) / 5);
  near(a.detectableShiftBps, b.detectableShiftBps * 2);
  assert.deepEqual(a.totalFundingYearsForShift, b.totalFundingYearsForShift);
  assert.ok(a.totalFundingYearsForShift[1] > a.totalFundingYearsForShift[5]);
});

function panel() {
  return { complete: Array.from({ length: 14 }, (_, i) => {
    const year = 2000 + i;
    const policies = Object.fromEntries(KNOWN.map((policy) => {
      const signal = policy === "afterDrop" ? 0 : (i % 4 - 2) / 10;
      return [policy, { meanEdgePercent: signal, phaseEdges: { 1: signal, 14: signal, 28: signal } }];
    }));
    return { year, from: `${year}-01-02`, mark: `${year + 1}-02-01`, policies };
  }), excluded: [] };
}

test("annual audit does not confuse overlapping marks, sparse triggers or missing years with precision", () => {
  const sample = panel();
  const scored = auditShortlistPrecision(sample);
  assert.equal(scored.status, "scored");
  assert.equal(scored.familyComparisons, 28);
  assert.equal(scored.years.length, 14);
  assert.deepEqual(scored.nonoverlapIncludingSettlement, [2000, 2002, 2004, 2006, 2008, 2010, 2012]);
  const row = scored.policies.shallow1.mean;
  assert.equal(row.status, "illustrative");
  assert.ok(row.atHigherEstimatedScale.single.detectableShiftBps < row.atHigherEstimatedScale.shortlistFamily.detectableShiftBps);
  assert.equal(scored.policies.afterDrop.mean.status, "too_few_nonzero_years");
  assert.equal(auditShortlistPrecision({ ...sample, complete: sample.complete.slice(0, 11) }).status, "insufficient_history");
  assert.equal(auditShortlistPrecision({ ...sample, complete: sample.complete.filter(({ year }) => year !== 2003) }).status,
    "incomplete_annual_panel");
  sample.complete[0].policies.shallow1.phaseEdges[1] = NaN;
  assert.throws(() => auditShortlistPrecision(sample), /complete paired/);
});
