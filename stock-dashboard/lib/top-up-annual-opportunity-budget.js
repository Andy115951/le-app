const { annualMixPanel } = require("./top-up-annual-mix-certificate");
const { regretBudgetFiniteLp } = require("./top-up-cutoff-regret");

const BUDGETS = [0, 0.05, 0.1, 0.25], EPS = 1e-7;
const DAY = 86_400_000, MIN_TRAINING_YEARS = 3, TRAINING_BUFFER_DAYS = 7;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

function assessOpportunity(rows, weights, allowancePoints) {
  if (!rows.length || Math.abs(sum(Object.values(weights)) - 1) > EPS ||
      Object.values(weights).some((weight) => !Number.isFinite(weight) || weight < 0)) throw new Error("Use valid whole-rule weights");
  const scored = rows.map(({ edges, opportunity, ...id }) => {
    const values = Object.entries(weights).map(([key, weight]) => weight * edges[key]);
    if (!values.every(Number.isFinite) || !Number.isFinite(opportunity)) throw new Error("Needs complete outcomes and opportunity bounds");
    const edge = sum(values);
    const missed = opportunity - edge;
    if (missed < -EPS) throw new Error("The retrospective menu must bound the selected policy");
    return { ...id, edge, missed };
  });
  const lowest = scored.reduce((a, b) => a.edge <= b.edge ? a : b);
  const mostMissed = scored.reduce((a, b) => a.missed >= b.missed ? a : b);
  return { lowestVsEarliestPoints: lowest.edge, worstMissedOpportunityPoints: mostMissed.missed,
    scenariosOutsideAllowance: scored.filter(({ edge }) => edge < -allowancePoints - EPS).length,
    worstExecution: lowest, worstMissedOpportunity: mostMissed };
}

function solveAnnualOpportunityBudget(rows, allowancePoints) {
  if (!rows.length || !Number.isFinite(allowancePoints) || allowancePoints < 0) throw new Error("Use a finite nonnegative historic loss allowance");
  const cases = rows.map(({ edges, opportunity }) => {
    const { executeEarliest, ...other } = edges;
    if (executeEarliest !== 0) throw new Error("Earliest must be the zero reference");
    return { edges: { earliest: 0, ...other }, opportunity };
  });
  const keys = Object.keys(cases[0].edges), opportunity = cases.map(({ opportunity }) => opportunity);
  let certificate, last;
  for (const pivotOptions of [{ tolerance: 1e-10, strongestPivot: true }, { tolerance: 1e-10 }, { tolerance: 1e-9, strongestPivot: true }]) {
    try {
      certificate = regretBudgetFiniteLp(cases, keys, allowancePoints, { opportunity, pivotOptions });
      break;
    } catch (error) {
      if (!/primal and dual|Infeasible regret-budget|did not converge/.test(error.message)) throw error;
      last = error;
    }
  }
  if (!certificate) throw last;
  const weights = Object.fromEntries(Object.entries(certificate.weights).map(([key, weight]) =>
    [key === "earliest" ? "executeEarliest" : key, weight]));
  const result = assessOpportunity(rows, weights, allowancePoints);
  if (result.scenariosOutsideAllowance || Math.abs(result.worstMissedOpportunityPoints + certificate.upper) > EPS) {
    throw new Error("Regret witness must match the certified floor");
  }
  return { weights, ...result, certifiedMissedOpportunityFloorPoints: -certificate.upper };
}

function auditAnnualOpportunityBudget(input) {
  const rows = annualMixPanel(input, { includeOpportunity: true });
  const latest = Math.max(...rows.map(({ year }) => year));
  const train = rows.filter(({ year, mark }) => year < latest && mark < latest + "-01-01");
  const holdout = rows.filter(({ year }) => year === latest);
  const earliest = { executeEarliest: 1 };
  return { scope: "paired_historical_missed_opportunity_tradeoff_not_fund_action", scenarios: rows.length, holdoutYear: latest,
    earliest: { full: assessOpportunity(rows, earliest, 0), holdout: assessOpportunity(holdout, earliest, 0) },
    allowances: BUDGETS.map((points) => {
      const fullHistory = solveAnnualOpportunityBudget(rows, points);
      const earlier = solveAnnualOpportunityBudget(train, points);
      return { allowancePoints: points, fullHistory, earlier, holdout: assessOpportunity(holdout, earlier.weights, points) };
    }) };
}

function annualOpportunityWindows(rows) {
  const years = [...new Set(rows.map(({ year }) => year))].sort((a, b) => a - b);
  const byYear = new Map(years.map((year) => [year, rows.filter((row) => row.year === year)]));
  if (years.some((year) => !Number.isInteger(year) || byYear.get(year).some(({ mark }) =>
    typeof mark !== "string" || mark.slice(0, 4) !== String(year) || !Number.isFinite(Date.parse(mark))))) {
    throw new Error("Chronological evaluation needs settled, dated cohorts");
  }
  return years.flatMap((year) => {
    const buffer = new Date(Date.UTC(year, 0, 1) - TRAINING_BUFFER_DAYS * DAY).toISOString().slice(0, 10);
    const prior = years.filter((oldYear) => oldYear < year && byYear.get(oldYear).every(({ mark }) => mark <= buffer));
    if (prior.length < MIN_TRAINING_YEARS) return [];
    const modes = Object.fromEntries(Object.entries({ expanding: prior, recentThree: prior.slice(-MIN_TRAINING_YEARS) })
      .map(([mode, trainYears]) => [mode, { trainYears, trainingRows: trainYears.flatMap((y) => byYear.get(y)) }]));
    return [{ year, holdout: byYear.get(year), maturityBufferThrough: buffer, modes }];
  });
}

function walkAnnualOpportunity(rows, allowances = BUDGETS) {
  const windows = annualOpportunityWindows(rows).map(({ year, holdout, maturityBufferThrough, modes: training }) => {
    const earliest = assessOpportunity(holdout, { executeEarliest: 1 }, 0);
    const modes = Object.fromEntries(Object.entries(training).map(([mode, { trainYears, trainingRows }]) => {
        const comparison = allowances.map((allowancePoints) => {
          const fitted = solveAnnualOpportunityBudget(trainingRows, allowancePoints);
          const test = assessOpportunity(holdout, fitted.weights, allowancePoints);
          const reduction = earliest.worstMissedOpportunityPoints - test.worstMissedOpportunityPoints;
          return { allowancePoints, weights: fitted.weights, test, reductionVsEarliestPoints: reduction,
            reducedWithoutOverrun: reduction > EPS && test.scenariosOutsideAllowance === 0 };
        });
        return [mode, { trainYears, comparison }];
      }));
    return { year, holdoutScenarios: holdout.length, maturityBufferThrough, earliest, modes };
  });
  const byMode = Object.fromEntries(["expanding", "recentThree"].map((mode) => [mode, allowances.map((allowancePoints, i) => {
    const checks = windows.map((window) => window.modes[mode].comparison[i]);
    return { allowancePoints, testYears: windows.length,
      yearsReducedMissedOpportunity: checks.filter(({ reductionVsEarliestPoints }) => reductionVsEarliestPoints > EPS).length,
      yearsExceededAllowance: checks.filter(({ test }) => test.scenariosOutsideAllowance > 0).length,
      yearsReducedWithoutOverrun: checks.filter(({ reducedWithoutOverrun }) => reducedWithoutOverrun).length };
  })]));
  return { scope: "chronological_historical_opportunity_budget_checks_not_prospective", minTrainingYears: MIN_TRAINING_YEARS,
    trainingMarkBufferDays: TRAINING_BUFFER_DAYS, byMode, windows };
}

function auditAnnualOpportunityWalkForward(input) {
  return walkAnnualOpportunity(annualMixPanel(input, { includeOpportunity: true }));
}

module.exports = { assessOpportunity, solveAnnualOpportunityBudget, auditAnnualOpportunityBudget,
  annualOpportunityWindows, walkAnnualOpportunity, auditAnnualOpportunityWalkForward };
