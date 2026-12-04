const { isDate } = require("./drawdown-vxn-study");
const { curveMonths } = require("./top-up-yield-curve");
const { fitPayoffs, chooseWait } = require("./top-up-entry-payoff");

const ACTIONS = [0, 5];
const ARCHIVES = ["2010-2019", "2020-2023", "2024", "2025", "2026"];
const HORIZONS = [2, 3];
const MARGINS = { Zero: 0, TenBps: 0.1 };
const month = (date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;

function parseTreasuryParCurves(files, through) {
  if (!files.length || !isDate(through)) throw new Error("Need Treasury CSV inputs and a historical cutoff");
  const byDate = new Map();
  const cells = (line) => line.split(",").map((value) => value.trim().replace(/^"([^"]*)"$/, "$1"));
  const parseYield = (value) => {
    if (/^(?:|\.|N\/A)$/i.test(value)) return null;
    if (!/^-?\d+(?:\.\d+)?$/.test(value) || Math.abs(Number(value)) > 30) {
      throw new Error("Invalid Treasury 3-month or 10-year par yield");
    }
    return Number(value);
  };
  for (const file of files) {
    const [header, ...lines] = file.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
    const fields = cells(header).map((field) => field.toLowerCase());
    const [dateIndex, shortIndex, longIndex] = ["date", "3 mo", "10 yr"].map((name) => fields.indexOf(name));
    if ([dateIndex, shortIndex, longIndex].includes(-1) || new Set(fields).size !== fields.length || !lines.length) {
      throw new Error("Expected U.S. Treasury par yield data with Date, 3 Mo and 10 Yr columns");
    }
    for (const line of lines) {
      if (!line.trim()) continue;
      const values = cells(line);
      const parsed = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(values[dateIndex] ?? "");
      if (values.length !== fields.length || !parsed) throw new Error("Invalid Treasury CSV row");
      const [, m, d, year] = parsed;
      const date = `${year.length === 2 ? "20" + year : year}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
      if (!isDate(date)) throw new Error("Invalid Treasury observation date");
      if (date > through) continue;
      if (byDate.has(date)) throw new Error("Duplicate Treasury curve date");
      const short = parseYield(values[shortIndex]), long = parseYield(values[longIndex]);
      byDate.set(date, short === null || long === null ? null : { date, spread: long - short });
    }
  }
  const rows = [...byDate.values()].filter(Boolean).sort((a, b) => a.date.localeCompare(b.date));
  if (!rows.length) throw new Error("No paired Treasury observations by the historical cutoff");
  return rows;
}

function withBufferedCurveLevel(featureAt, monthly, lag) {
  if (!HORIZONS.includes(lag)) throw new Error("Use a two- or three-month Treasury curve lag");
  return (row) => {
    const spread = monthly.get(month(row.date) - lag)?.spread;
    if (!Number.isFinite(spread)) throw new Error(`Missing complete buffered Treasury month for ${row.date}`);
    return [...featureAt(row), spread];
  };
}

function curveFiveDayPolicies(samples, featureAt, curve) {
  const monthly = curveMonths(curve);
  const policies = { fixedFive: () => ACTIONS[1] };
  for (const lag of [null, ...HORIZONS]) {
    const key = lag === null ? "price" : `curveLag${lag}`;
    const at = lag === null ? featureAt : withBufferedCurveLevel(featureAt, monthly, lag);
    const trainingAt = lag === null ? ({ x }) => x : withBufferedCurveLevel(({ x }) => x, monthly, lag);
    const fit = fitPayoffs(samples.map((sample) => ({ ...sample, x: trainingAt(sample) })), ACTIONS);
    for (const [suffix, margin] of Object.entries(MARGINS)) {
      policies[key + suffix] = (row) => chooseWait(fit, at(row), margin, false, ACTIONS);
    }
  }
  return policies;
}

module.exports = { ACTIONS, ARCHIVES, HORIZONS, MARGINS, parseTreasuryParCurves, withBufferedCurveLevel, curveFiveDayPolicies };
