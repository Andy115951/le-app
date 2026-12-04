const test = require("node:test");
const assert = require("node:assert/strict");
const { scoreMean, fitMeanBudget, fitDeletionMeanBudget, walkAnnualMean } = require("../lib/top-up-annual-mean-budget");

const row = (year, edge) => ({ year, edges: { executeEarliest: 0, wait: edge } });
const equal = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, a + " vs " + b);

test("Duplicating scenarios from one year cannot make that year count more", () => {
  const rows = [...Array(10).fill(row(2030, 0.1)), row(2031, -0.2)];
  equal(scoreMean(rows, { wait: 1 }, null).meanEdgePoints, -0.05);
  assert.deepEqual(fitMeanBudget(rows, null).weights, { executeEarliest: 1 });
});

test("The equal-year mean has a checked bound and the loss floor is enforced separately", () => {
  const rows = [row(2030, 1), row(2031, -0.2)];
  const fit = fitMeanBudget(rows, 0.05);
  equal(fit.weights.wait, 0.25);
  equal(fit.meanEdgePoints, 0.1);
  equal(fit.upperMeanPoints, 0.1);
  equal(fit.worstEdgePoints, -0.05);
  assert.equal(fit.exceededAllowance, 0);
  equal(fitMeanBudget(rows, null).meanEdgePoints, 0.4);
  assert.equal(scoreMean([row(2032, -1)], fit.weights, 0.05).exceededAllowance, 1);
});

test("A single strong year cannot justify a waiting rule that otherwise loses", () => {
  const rows = [row(2030, 1.2), row(2031, -0.2), row(2032, -0.3)];
  assert.deepEqual(fitMeanBudget(rows, null).weights, { wait: 1 });
  assert.deepEqual(fitDeletionMeanBudget(rows, null).weights, { executeEarliest: 1 });
});

test("Year-deletion fit permits stable positive edge but retains the common loss floor", () => {
  const rows = [row(2030, -0.2), row(2030, 0.4), row(2031, 0.3), row(2032, 0.5)];
  const fit = fitDeletionMeanBudget(rows, 0.05);
  equal(fit.weights.wait, 0.25);
  equal(fit.weakestDeletionMeanPoints, 0.05);
  equal(fit.upperDeletionMeanPoints, 0.05);
  equal(fit.worstEdgePoints, -0.05);
  assert.deepEqual(fit.deletionRows.map(({ omittedYear }) => omittedYear), [2030, 2031, 2032]);
});

test("Deleting training years never makes held-out outcomes available to the fit", () => {
  const train = [row(2030, 0.2), row(2031, 0.3), row(2032, 0.5)];
  const run = (edge) => walkAnnualMean([...train, row(2033, edge)].map((entry) =>
    ({ ...entry, mark: entry.year + "-11-20" })), { useDeletion: true }).windows[0].modes.recentThree;
  const good = run(0.1), bad = run(-0.3);
  assert.deepEqual(good.trainYears, [2030, 2031, 2032]);
  assert.deepEqual(good.results.map(({ fit }) => fit), bad.results.map(({ fit }) => fit));
  equal(good.results.at(-1).test.meanEdgePoints, 0.1);
  equal(bad.results.at(-1).test.meanEdgePoints, -0.3);
});

test("The deletion certificate finds complementary policies rather than picking only a pure rule", () => {
  const rows = [[-2, 3], [0.5, 0.5], [3, -2]].map(([a, b], i) => ({
    year: 2030 + i, edges: { executeEarliest: 0, a, b }
  }));
  const fit = fitDeletionMeanBudget(rows, null);
  equal(fit.weights.a, 0.5);
  equal(fit.weights.b, 0.5);
  equal(fit.weakestDeletionMeanPoints, 0.5);
  equal(fit.upperDeletionMeanPoints, 0.5);
});
