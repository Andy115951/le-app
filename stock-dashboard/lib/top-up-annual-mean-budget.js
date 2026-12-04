const { annualMixPanel } = require("./top-up-annual-mix-certificate");
const { annualOpportunityWindows } = require("./top-up-annual-opportunity-budget");
const { simplex } = require("./top-up-joint-convex");

const ALLOWANCES = [0, 0.05, 0.1, 0.25, null], EPS = 1e-7;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const mean = (xs) => sum(xs) / xs.length;

function annualWeights(rows) {
  const counts = new Map();
  for (const { year } of rows) {
    if (!Number.isInteger(year)) throw new Error("Balance over named years");
    counts.set(year, (counts.get(year) ?? 0) + 1);
  }
  return rows.map(({ year }) => 1 / (counts.size * counts.get(year)));
}

function scoreMean(rows, weights, allowance) {
  if (!rows.length || Math.abs(sum(Object.values(weights)) - 1) > EPS ||
      Object.values(weights).some((value) => !Number.isFinite(value) || value < 0)) throw new Error("Use the full allocation");
  const edge = rows.map(({ edges }) => sum(Object.entries(weights).map(([key, weight]) => edges[key] * weight)));
  if (edge.some((x) => !Number.isFinite(x))) throw new Error("Do not score a missing candidate");
  return { meanEdgePoints: sum(annualWeights(rows).map((weight, i) => weight * edge[i])),
    worstEdgePoints: Math.min(...edge),
    exceededAllowance: allowance === null ? null : edge.filter((x) => x < -allowance - EPS).length };
}

function fitMeanBudget(rows, allowance) {
  if (!rows.length || allowance !== null && (!Number.isFinite(allowance) || allowance < 0)) {
    throw new Error("Use paired historical rows and a nonnegative or disabled bound");
  }
  const keys = Object.keys(rows[0].edges).filter((key) => key !== "executeEarliest");
  if (rows.some(({ edges }) => edges.executeEarliest !== 0 || keys.some((key) => !Number.isFinite(edges[key])))) {
    throw new Error("Mean objective needs the same matched policies");
  }
  const aging = annualWeights(rows);
  const objective = keys.map((key) => sum(rows.map(({ edges }, i) => aging[i] * edges[key])));
  const constraints = [keys.map(() => 1), ...(allowance === null ? [] : rows.map(({ edges }) => keys.map((key) => -edges[key])))];
  const rhs = [1, ...constraints.slice(1).map(() => allowance)];
  const { values, dual } = simplex(constraints, rhs, objective, { strongestPivot: true, tolerance: 1e-10 });
  const clean = values.map((value) => Math.max(0, value)), total = sum(clean);
  if (total > 1 + EPS || values.some((value) => !Number.isFinite(value) || value < -EPS) ||
      dual.some((value) => !Number.isFinite(value) || value < -EPS)) throw new Error("Infeasible mean-budget certificate");
  const weights = Object.fromEntries([["executeEarliest", Math.max(0, 1 - total)], ...keys.map((key, i) =>
    [key, clean[i] / Math.max(1, total)])].filter(([, weight]) => weight > 0));
  const result = scoreMean(rows, weights, allowance);
  const multipliers = dual.slice(1).map((v) => Math.max(0, v));
  const bestWeighted = Math.max(0, ...objective.map((value, j) =>
    value - sum(multipliers.map((w, i) => w * constraints[i + 1][j]))));
  const upperMeanPoints = bestWeighted + (allowance ?? 0) * sum(multipliers);
  if (result.exceededAllowance || Math.abs(result.meanEdgePoints - upperMeanPoints) > EPS) {
    throw new Error("The mean return and its checked upper certificate disagree");
  }
  return { weights, ...result, upperMeanPoints };
}

function fitDeletionMeanBudget(rows, allowance) {
  if (!rows.length || allowance !== null && (!Number.isFinite(allowance) || allowance < 0)) {
    throw new Error("Use paired historical rows and a nonnegative or disabled bound");
  }
  const keys = Object.keys(rows[0].edges).filter((key) => key !== "executeEarliest");
  const years = [...new Set(rows.map(({ year }) => year))].sort((a, b) => a - b);
  if (years.length < 3 || rows.some(({ year, edges }) => !Number.isInteger(year) || edges.executeEarliest !== 0 ||
      keys.some((key) => !Number.isFinite(edges[key])))) {
    throw new Error("Use complete paired outcomes from at least three dated years");
  }
  const folds = years.map((year) => rows.filter((row) => row.year !== year));
  const coefficients = folds.map((fold) => {
    const aging = annualWeights(fold);
    return keys.map((key) => sum(fold.map(({ edges }, i) => aging[i] * edges[key])));
  });
  const risk = allowance === null ? [] : rows.map(({ edges }) => keys.map((key) => -edges[key]));
  // Maximize the common floor across all deletions; unallocated weight follows earliest.
  const matrix = [[...keys.map(() => 1), 0], ...coefficients.map((edge) => [...edge.map((value) => -value), 1]),
    ...risk.map((edge) => [...edge, 0])];
  const { values, dual } = simplex(matrix, [1, ...folds.map(() => 0), ...risk.map(() => allowance)],
    [...keys.map(() => 0), 1], { tolerance: 1e-10 });
  const shares = values.slice(0, keys.length).map((v) => Math.max(0, v));
  const total = sum(shares);
  const foldDual = dual.slice(1, 1 + folds.length).map((v) => Math.max(0, v));
  const riskDual = dual.slice(1 + folds.length).map((v) => Math.max(0, v));
  const foldTotal = sum(foldDual);
  if (total > 1 + EPS || Math.abs(foldTotal - 1) > EPS ||
      [...values, ...dual].some((v) => !Number.isFinite(v) || v < -EPS)) {
    throw new Error("Invalid year-deletion certificate");
  }
  const upperDeletionMeanPoints = Math.max(0, ...keys.map((_, j) =>
    (sum(foldDual.map((mass, i) => mass * coefficients[i][j])) -
     sum(riskDual.map((cost, i) => cost * risk[i][j]))) / foldTotal)) +
    (allowance ?? 0) * sum(riskDual) / foldTotal;
  const weights = values.at(-1) <= EPS ? { executeEarliest: 1 } :
    Object.fromEntries([["executeEarliest", Math.max(0, 1 - total)], ...keys.map((key, i) =>
      [key, shares[i] / Math.max(1, total)])].filter(([, weight]) => weight > 0));
  const result = scoreMean(rows, weights, allowance);
  const deletionRows = folds.map((fold, i) => ({ omittedYear: years[i], meanEdgePoints: scoreMean(fold, weights, null).meanEdgePoints }));
  const weakestDeletionMeanPoints = Math.min(...deletionRows.map(({ meanEdgePoints }) => meanEdgePoints));
  if (result.exceededAllowance || Math.abs(weakestDeletionMeanPoints - upperDeletionMeanPoints) > EPS ||
      Math.abs(weakestDeletionMeanPoints - values.at(-1)) > EPS) {
    throw new Error("The year-deletion floor and checked upper certificate disagree");
  }
  return { weights, ...result, deletionRows, weakestDeletionMeanPoints, upperDeletionMeanPoints };
}

function walkAnnualMean(rows, { useDeletion = false } = {}) {
  const fitBudget = useDeletion ? fitDeletionMeanBudget : fitMeanBudget;
  const windows = annualOpportunityWindows(rows).map(({ year, holdout, modes }) => ({
    year, holdoutScenarios: holdout.length, modes: Object.fromEntries(Object.entries(modes).map(([key, { trainYears, trainingRows }]) =>
      [key, { trainYears, results: ALLOWANCES.map((allowance) => {
        const fit = fitBudget(trainingRows, allowance);
        const test = scoreMean(holdout, fit.weights, allowance);
        return { allowance, fit, test, positiveWithinAllowance: test.meanEdgePoints > EPS && !test.exceededAllowance };
      }) }]))
  }));
  if (!windows.length) throw new Error("Need at least four dated historical year groups");
  const byMode = Object.fromEntries(["expanding", "recentThree"].map((mode) => [mode, ALLOWANCES.map((allowance, i) => {
    const results = windows.map((w) => w.modes[mode].results[i]);
    return { allowance, meanOutOfFitYearPoints: mean(results.map(({ test }) => test.meanEdgePoints)),
      ...(useDeletion ? { yearsUsedWaitingRules: results.filter(({ fit }) => (fit.weights.executeEarliest ?? 0) < 1 - EPS).length } : {}),
      yearsWithPositiveMean: results.filter(({ test }) => test.meanEdgePoints > EPS).length,
      yearsOutsideAllowance: allowance === null ? null : results.filter(({ test }) => test.exceededAllowance > 0).length,
      yearsPositiveWithinAllowance: results.filter(({ positiveWithinAllowance }) => positiveWithinAllowance).length };
  })]));
  return { scope: useDeletion ? "annual_delete_one_year_maximin_mean_not_prospective" :
    "annual_mean_under_historical_loss_constraint_not_prospective", byMode, windows };
}

const auditAnnualMeanWalkForward = (input) => walkAnnualMean(annualMixPanel(input));
const auditAnnualDeletionWalkForward = (input) => walkAnnualMean(annualMixPanel(input), { useDeletion: true });

module.exports = { fitMeanBudget, fitDeletionMeanBudget, scoreMean, walkAnnualMean, auditAnnualMeanWalkForward, auditAnnualDeletionWalkForward };
