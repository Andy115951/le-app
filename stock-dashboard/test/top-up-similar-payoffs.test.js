const assert = require("node:assert/strict");
const test = require("node:test");
const { fitSimilarPayoffs } = require("../lib/top-up-similar-payoffs");

const scale = { center: [0], scale: [1] };
const sample = (year, i, x, payoff) => ({ date: `${year}-01-01`, i, x: [x], y: [0, payoff] });
const years = [2030, 2031, 2032];
const nonlinear = years.flatMap((year) => Array.from({ length: 5 }, (_, b) =>
  [[-2, 1], [0, -1], [2, 1]].map(([x, y], j) => sample(year, b * 23 + j, x, y))).flat());

test("fixed similarity weights discover a symmetric payoff a linear slope would miss", () => {
  const fit = fitSimilarPayoffs(nonlinear, scale, 1);
  assert.ok(fit([-2]).predictions[1] > 0);
  assert.ok(fit([0]).predictions[1] < 0);
  assert.ok(fit([2]).predictions[1] > 0);
  assert.ok(Math.abs(fit([-2]).predictions[1] - fit([2]).predictions[1]) < 1e-12);
  assert.equal(fit([0]).predictions[0], 0);
  assert.throws(() => fitSimilarPayoffs(nonlinear, scale, 1.4), /fixed bandwidth/);
  assert.throws(() => fit([NaN]), /Invalid query/);
});

test("fit gives each year equal weight before applying similarity", () => {
  const rows = [2, 3, 5].flatMap((offset, j) => Array.from({ length: offset * 23 }, (_, i) => sample(years[j], i, 0, j)));
  const prediction = fitSimilarPayoffs(rows, scale, 1)([0]);
  assert.ok(Math.abs(prediction.predictions[1] - 1) < 1e-12);
  assert.ok(Math.abs(prediction.effectiveYears - 3) < 1e-12);
});

test("unfamiliar or calendar-concentrated situations default to abstention", () => {
  const fit = fitSimilarPayoffs(nonlinear, scale, 1);
  const distant = fit([100]);
  assert.equal(distant.predictions, null);
  assert.ok(distant.affinity < 0.01);
  const clustered = years.flatMap((year) => Array.from({ length: 20 }, (_, i) => sample(year, i, 0, 1)));
  const query = fitSimilarPayoffs(clustered, scale, 2)([0]);
  assert.equal(query.predictions, null);
  assert.ok(query.effectiveYears > 2.5 && query.effectiveBlocks < 8);
  const oneYear = years.flatMap((year) => Array.from({ length: 12 }, (_, i) => sample(year, i * 23, year === 2030 ? 0 : 10, 1)));
  const narrow = fitSimilarPayoffs(oneYear, scale, 1)([0]);
  assert.equal(narrow.predictions, null);
  assert.ok(narrow.effectiveBlocks > 8 && narrow.effectiveYears < 2.5);
});
