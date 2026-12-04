const { isDate } = require("./drawdown-vxn-study");

const CUMULATIVE_TOLERANCE = 0.0021;
const RETURN_TOLERANCE_POINTS = 0.01;
const positive = (value) => Number.isFinite(value) && value > 0;

function prepareQdiiNavBasis({ from, through, rows, distributions } = {}) {
  if (!isDate(from) || !isDate(through) || from >= through || !Array.isArray(rows) || rows.length < 2 ||
      rows[0]?.date !== from || rows.at(-1)?.date !== through || !Array.isArray(distributions)) {
    throw new Error("Provide exact from/through NAV endpoints and an explicit distribution list (empty if verified none)");
  }
  const byDate = new Map();
  for (const distribution of distributions) {
    const { date, cashPerUnit, reportedReturnPercent } = distribution ?? {};
    if (!isDate(date) || date <= from || date > through || byDate.has(date) || !positive(cashPerUnit) ||
        Object.keys(distribution).some((key) => !["date", "cashPerUnit", "reportedReturnPercent"].includes(key)) ||
        (reportedReturnPercent !== undefined && !Number.isFinite(reportedReturnPercent))) {
      throw new Error("Invalid or duplicate cash distribution; use amount per one unit and an included ex-date after from");
    }
    byDate.set(date, distribution);
  }
  if (!positive(rows[0].cumulativeNav) || !positive(rows.at(-1).cumulativeNav)) {
    throw new Error("Both endpoints need a positive cumulative NAV for reconciliation");
  }
  let cashPaid = rows[0].cumulativeNav - rows[0].unitNav;
  let checkedCumulativeRows = 0;
  let checkedDistributionReturns = 0;
  let appliedDistributions = 0;
  let value = 1;
  const series = rows.map((row, i) => {
    const { date, unitNav, cumulativeNav } = row ?? {};
    if (!isDate(date) || (i && rows[i - 1].date >= date) || !positive(unitNav) ||
        (cumulativeNav !== null && !positive(cumulativeNav))) {
      throw new Error("NAV rows must be sorted and unique, with positive unit NAV and positive or explicitly null cumulative NAV");
    }
    const distribution = byDate.get(date);
    if (distribution) {
      cashPaid += distribution.cashPerUnit;
      appliedDistributions++;
    }
    if (cumulativeNav !== null) {
      // Compare against the full declared cash ledger, including across missing cumulative marks.
      if (Math.abs(cumulativeNav - unitNav - cashPaid) > CUMULATIVE_TOLERANCE) {
        throw new Error(`${date}: cumulative NAV does not reconcile; check missing actions, amount units, or a split/conversion`);
      }
      checkedCumulativeRows++;
    }
    if (i) {
      const dailyRatio = (unitNav + (distribution?.cashPerUnit ?? 0)) / rows[i - 1].unitNav;
      if (distribution?.reportedReturnPercent !== undefined) {
        if (Math.abs((dailyRatio - 1) * 100 - distribution.reportedReturnPercent) > RETURN_TOLERANCE_POINTS) {
          throw new Error(`${date}: declared cash distribution does not match the reported ex-date return`);
        }
        checkedDistributionReturns++;
      }
      value *= dailyRatio;
      if (!positive(value)) throw new Error("Adjusted NAV is outside the supported range");
    }
    return { date, nav: value };
  });
  if (appliedDistributions !== byDate.size) throw new Error("Every declared ex-date must have a matching valuation mark");
  return { series, audit: { from, through, marks: series.length, checkedCumulativeRows,
    missingCumulativeRows: series.length - checkedCumulativeRows, appliedDistributions, checkedDistributionReturns } };
}

module.exports = { prepareQdiiNavBasis };
