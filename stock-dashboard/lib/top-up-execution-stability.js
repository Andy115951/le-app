const { pairedBlockBands } = require("./top-up-paired-block-bands");
const { isDate } = require("./drawdown-vxn-study");

const BLOCKS = [3, 6], MIN_MONTHS = 24;
const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;

function summarizeExecutionStability(matureDates, bySize) {
  const scope = "historical_equal_month_paired_block_sensitivity_not_forward_validation";
  const portfolios = Object.entries(bySize);
  if (!portfolios.length || !matureDates.length || matureDates.some((date, i) => !isDate(date) || (i > 0 && date <= matureDates[i - 1]))) {
    throw new Error("Need chronological mature dates and a paired execution panel");
  }
  const calendar = new Map();
  for (const date of matureDates) {
    const month = date.slice(0, 7);
    if (!calendar.has(month)) calendar.set(month, []);
    calendar.get(month).push(date);
  }
  const months = [...calendar.keys()];
  const interior = months.slice(1, -1);
  const coverage = { scope, boundaryMonthsExcluded: [...new Set([months[0], months.at(-1)])], interiorMonths: interior.length };
  const maps = portfolios.map(([size, rows]) => {
    const map = new Map(rows.map(({ date, edges }) => [date, edges]));
    if (map.size !== rows.length) throw new Error("Duplicate matched dates");
    const keys = Object.keys(rows[0]?.edges ?? {});
    if (rows.some(({ edges }) => Object.keys(edges).length !== keys.length || keys.some((key) => !Number.isFinite(edges[key])))) {
      throw new Error("Every execution date must price the same paired variants");
    }
    return { size, map, keys };
  });
  const serial = (month) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1;
  const missing = interior.filter((month) => calendar.get(month).some((date) => maps.some(({ map }) => !map.has(date))));
  for (let i = 1; i < months.length; i++) {
    for (let gap = serial(months[i - 1]) + 1; gap < serial(months[i]); gap++) {
      missing.push(`${Math.floor(gap / 12)}-${String(gap % 12 + 1).padStart(2, "0")}`);
    }
  }
  if (missing.length) return { ...coverage, status: "incomplete_matched_months", incompleteMonths: missing.sort() };
  if (interior.length < MIN_MONTHS) return { ...coverage, status: "insufficient_complete_months" };
  const keys = maps.flatMap(({ size, keys }) => keys.map((key) => `${size}:${key}`));
  const rows = interior.map((month) => Object.fromEntries(maps.flatMap(({ size, map, keys }) => keys.map((key) =>
    [`${size}:${key}`, mean(calendar.get(month).map((date) => map.get(date)[key]))]))));
  const bands = BLOCKS.map((blockMonths) => ({ blockMonths, ...pairedBlockBands(rows, blockMonths, keys) }));
  return { ...coverage, status: "scored", from: interior[0], through: interior.at(-1),
    matchedDates: interior.reduce((n, month) => n + calendar.get(month).length, 0), familyMembers: keys.length, bands,
    positiveLowerBandBothLengths: keys.filter((key) => bands.every((band) => band.policies[key].simultaneousBandPercent?.[0] > 0)) };
}

module.exports = { summarizeExecutionStability };
