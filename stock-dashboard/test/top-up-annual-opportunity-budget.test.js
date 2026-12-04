const test = require("node:test");
const assert = require("node:assert/strict");
const { assessOpportunity, solveAnnualOpportunityBudget, walkAnnualOpportunity } = require("../lib/top-up-annual-opportunity-budget");

const rows = [
  { source: "synthetic_a", edges: { executeEarliest: 0, wait: 1 }, opportunity: 2 },
  { source: "synthetic_b", edges: { executeEarliest: 0, wait: -0.2 }, opportunity: 0.2 }
];
const equal = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, a + " vs " + b);

test("The opportunity budget cannot trade away a promised worst-case floor", () => {
  const strict = solveAnnualOpportunityBudget(rows, 0);
  assert.deepEqual(strict.weights, { executeEarliest: 1 });
  equal(strict.worstMissedOpportunityPoints, 2);
  const allowed = solveAnnualOpportunityBudget(rows, 0.05);
  equal(allowed.weights.wait, 0.25);
  equal(allowed.lowestVsEarliestPoints, -0.05);
  equal(allowed.worstMissedOpportunityPoints, 1.75);
  equal(allowed.certifiedMissedOpportunityFloorPoints, 1.75);
});

test("A historical allowance is not applied retroactively to a new period", () => {
  const trained = solveAnnualOpportunityBudget(rows, 0.05);
  const scored = assessOpportunity([{ edges: { executeEarliest: 0, wait: -1 }, opportunity: 1.5 }], trained.weights, 0.05);
  assert.equal(scored.scenariosOutsideAllowance, 1);
  equal(scored.lowestVsEarliestPoints, -0.25);
  equal(scored.worstMissedOpportunityPoints, 1.75);
  assert.throws(() => solveAnnualOpportunityBudget([{ ...rows[0], opportunity: 0.5 }, rows[1]], 0.05), /bound each policy/);
});

test("A test year never sees its own rows or a preceding cohort inside the settlement buffer", () => {
  const cohort = (year, mark = year + "-12-01") => rows.map((row) => ({ ...row, year, mark }));
  const sample = [...cohort(2020), ...cohort(2021), ...cohort(2022, "2022-12-28"), ...cohort(2023), ...cohort(2024)];
  const audit = walkAnnualOpportunity(sample, [0.05]);
  assert.deepEqual(audit.windows.map(({ year }) => year), [2024]);
  assert.deepEqual(audit.windows[0].modes.expanding.trainYears, [2020, 2021, 2022, 2023]);
  assert.deepEqual(audit.windows[0].modes.recentThree.trainYears, [2021, 2022, 2023]);
  equal(audit.windows[0].modes.expanding.comparison[0].reductionVsEarliestPoints, 0.25);
  assert.equal(audit.byMode.expanding[0].yearsReducedWithoutOverrun, 1);
  assert.throws(() => walkAnnualOpportunity([...sample, { ...rows[0], year: 2025, mark: "2026-01-01" }]), /dated cohorts/);
});
