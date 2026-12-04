const { pairedBlockBands } = require("./top-up-paired-block-bands");
const { priorDrawdowns } = require("./top-up-pullback-ladder");
const { prepareBlock } = require("./top-up-threshold-search");

const MIN_YEARS = 12, LOT_CENTS = 4000, MAX_BP = 2000;
const mean = (xs) => xs.reduce((sum, x) => sum + x, 0) / xs.length;

function annualFundingBlocks({ market, rows, from, paydays }) {
  const depths = priorDrawdowns(rows, market), end = rows.at(-1).date;
  const firstYear = Number(from.slice(0, 4)) + (from.endsWith("-01-01") ? 0 : 1);
  const lastYear = Number(end.slice(0, 4)) - (end.endsWith("-12-31") ? 0 : 1);
  const groups = [];
  for (let year = firstYear; year <= lastYear; year++) {
    const buffer = `${year + 1}-03-31`;
    groups.push({ year, block: prepareBlock(rows, depths, `${year}-01-01`, end < buffer ? end : buffer,
      LOT_CENTS, `${year}-12-31`, paydays) });
  }
  return { groups, depths };
}

function annualThresholdPanel(options) {
  const { groups } = annualFundingBlocks(options);
  const grid = [...new Set(groups.flatMap(({ block }) => block.months === 12 ? block.candidates() : []))].sort((a, b) => a - b);
  const candidates = grid.map((bp, i) => ({ key: `drawdown:${bp}`, minBp: bp,
    maxBp: i + 1 === grid.length ? MAX_BP : grid[i + 1] - 1 }));
  for (let lag = 1; lag <= 3; lag++) candidates.push({ key: `fixed:${lag}`, lag });
  const complete = [], excluded = [];
  for (const { year, block } of groups) {
    if (block.months !== 12) {
      excluded.push({ year, reason: "missing_mature_funding_months", months: block.months });
      continue;
    }
    const edges = Object.fromEntries(candidates.map(({ key, minBp, lag }) => [key,
      (lag === undefined ? block.price(minBp) : block.fixed(lag))?.meanEdgePercent ?? null]));
    if (Object.values(edges).some((edge) => !Number.isFinite(edge))) {
      excluded.push({ year, reason: "unmatched_principal", months: block.months });
      continue;
    }
    complete.push({ year, mark: block.mark, edges });
  }
  return { candidates, complete, excluded };
}

function summarizeThresholdFamily({ candidates, complete, excluded }) {
  const report = { completeYears: complete.map(({ year, mark }) => ({ year, mark })), excluded,
    distinctThresholdRanges: candidates.filter(({ minBp }) => minBp !== undefined).length,
    status: excluded.length ? "incomplete_annual_panel" : complete.length >= MIN_YEARS ? "scored" : "insufficient_history" };
  if (!complete.length) return { ...report, policies: [], calibration: [] };
  const keys = candidates.map(({ key }) => key);
  const samples = complete.map(({ edges }) => edges);
  const result = report.status === "scored"
    ? [1, 3].map((blockYears) => ({ blockYears, ...pairedBlockBands(samples, blockYears, keys) })) : [];
  const policies = candidates.map((candidate) => ({
    ...candidate,
    meanEdgePercent: mean(samples.map((row) => row[candidate.key])),
    bands: result.map(({ blockYears, policies }) => ({ blockYears, ...policies[candidate.key] }))
  }));
  const maxBy = (entries, value) => entries.reduce((best, row) => !best || value(row) > value(best) + 1e-12 ? row : best, null);
  const drawdowns = policies.filter(({ minBp }) => minBp > 0);
  const extrema = (index) => {
    const band = (row) => row.bands[index].simultaneousBandPercent;
    const bounded = drawdowns.filter((row) => band(row));
    const largestUpper = maxBy(bounded, (row) => band(row)[1]);
    return {
      positiveRanges: bounded.filter((row) => band(row)[0] > 0).map(({ key }) => key),
      rangesWithoutBands: drawdowns.length - bounded.length,
      highestUpperPercent: largestUpper ? band(largestUpper)[1] : null,
      highestUpperKey: largestUpper?.key ?? null
    };
  };
  return { ...report, bestObservedThreshold: maxBy(drawdowns, (row) => row.meanEdgePercent),
    calibration: result.map(({ blockYears, draws, level, simultaneousCriticalValue }, i) => ({
      blockYears, draws, level, simultaneousCriticalValue, ...extrema(i)
    })), policies };
}

function auditThresholdFamily(options) {
  return { scope: "historical_simultaneous_shallow_and_deep_threshold_inference_not_prospective",
    minimumYears: MIN_YEARS, thresholdsBps: { from: 0, through: MAX_BP, step: 1 },
    evaluatedMetric: "equal_year_equal_funding_phase_terminal_extra_value_vs_earliest_percent",
    ...summarizeThresholdFamily(annualThresholdPanel(options)) };
}

module.exports = { annualFundingBlocks, annualThresholdPanel, auditThresholdFamily, summarizeThresholdFamily };
