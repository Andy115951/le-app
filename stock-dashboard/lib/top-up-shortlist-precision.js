const { KNOWN } = require("./top-up-shortlist-comparison");
const { isDate } = require("./drawdown-vxn-study");

const MIN_YEARS = 12, MIN_VARIABLE_YEARS = 3;
const PHASES = ["mean", "1", "14", "28"], BLOCKS = [1, 3], EFFECTS_BPS = [1, 5, 10];
const CHALLENGERS = KNOWN.filter((policy) => policy !== "earliest"), EPS = 1e-8;
const mean = (xs) => xs.reduce((sum, value) => sum + value, 0) / xs.length;
const ALPHA = 0.05, POWER = 0.8, MULTIPLICITY = 28;
const Z_POWER = 0.841621233573;
const CRITICAL = { single: 1.644853626951, shortlistFamily: 2.913726318334 };

function circularLongRunScale(values, blockYears) {
  if (!Number.isInteger(blockYears) || blockYears < 1 || blockYears >= values.length || !values.every(Number.isFinite)) {
    throw new Error("Precision calculation needs finite contiguous paired values");
  }
  const center = mean(values);
  const blockCenters = values.map((_, start) =>
    mean(Array.from({ length: blockYears }, (_, i) => values[(start + i) % values.length] - center)));
  return Math.sqrt(blockYears * mean(blockCenters.map((value) => value ** 2)));
}

function precisionForEffects(scalePoints, usableYears, critical) {
  const mult = critical + Z_POWER;
  return { detectableShiftBps: 100 * mult * scalePoints / Math.sqrt(usableYears),
    totalFundingYearsForShift: Object.fromEntries(EFFECTS_BPS.map((bps) =>
      [bps, Math.ceil((100 * mult * scalePoints / bps) ** 2)])) };
}

function auditShortlistPrecision({ complete, excluded }) {
  if (CHALLENGERS.length * PHASES.length !== MULTIPLICITY) throw new Error("Update the planned multiplicity before changing the shortlist");
  const report = { scope: "historical_noise_scale_planning_not_predictive_power_or_forward_gate",
    effectBps: EFFECTS_BPS, oneSidedAlpha: ALPHA, nominalPower: POWER, familyComparisons: MULTIPLICITY,
    minimumYears: MIN_YEARS, minimumNonzeroYears: MIN_VARIABLE_YEARS, years: complete.map(({ year }) => year), excluded };
  if (excluded.length || complete.some(({ year }, i) => i && year !== complete[i - 1].year + 1)) {
    return { ...report, status: "incomplete_annual_panel" };
  }
  if (complete.length < MIN_YEARS) return { ...report, status: "insufficient_history" };
  let last = "";
  const nonoverlapIncludingSettlement = complete.filter(({ from, mark }) => {
    if (!isDate(from) || !isDate(mark) || from >= mark) throw new Error("Precision calculation needs dated annual settlement");
    if (from <= last) return false;
    last = mark;
    return true;
  }).map(({ year }) => year);
  const policies = Object.fromEntries(CHALLENGERS.map((policy) => [policy, Object.fromEntries(PHASES.map((phase) => {
    const values = complete.map(({ policies }) => phase === "mean" ? policies[policy].meanEdgePercent : policies[policy].phaseEdges[phase]);
    if (!values.every(Number.isFinite)) throw new Error("Annual precision needs complete paired policy outcomes");
    const activeYears = values.filter((value) => Math.abs(value) > EPS).length;
    const row = { activeYears, observedMeanEdgeBps: mean(values) * 100 };
    if (activeYears < MIN_VARIABLE_YEARS) return [phase, { ...row, status: "too_few_nonzero_years" }];
    const scenarios = BLOCKS.map((blockYears) => ({ blockYears, scalePoints: circularLongRunScale(values, blockYears) }));
    if (scenarios.some(({ scalePoints }) => !(scalePoints > EPS))) return [phase, { ...row, status: "degenerate_scale" }];
    const describe = (scalePoints) => Object.fromEntries(Object.entries(CRITICAL).map(([key, critical]) =>
      [key, precisionForEffects(scalePoints, complete.length, critical)]));
    return [phase, { ...row, status: "illustrative",
      scenarios: scenarios.map(({ blockYears, scalePoints }) => ({ blockYears, longRunScaleBps: 100 * scalePoints, ...describe(scalePoints) })),
      atHigherEstimatedScale: describe(Math.max(...scenarios.map(({ scalePoints }) => scalePoints))) }];
  }))]));
  return { ...report, status: "scored", nonoverlapIncludingSettlement, policies };
}

module.exports = { auditShortlistPrecision, circularLongRunScale, precisionForEffects };
