const { isDate } = require("./drawdown-vxn-study");

const BUFFER_DAYS = [14, 21];
const STATES = ["aboveBenchmark", "notAboveBenchmark"];
const NAV_LAG = 3, LOOKBACK = 5, DAY = 86400000;
const EPS = 1e-12;

function datedMap(rows, field) {
  if (!rows?.length || rows.some((row, i) => !isDate(row.date) || (i && rows[i - 1].date >= row.date) ||
      !Number.isFinite(row[field]) || row[field] <= 0)) throw new Error("Tracking inputs must be ordered positive dated marks");
  return new Map(rows.map((row) => [row.date, row[field]]));
}

function rightmost(ordered, bound) {
  let lo = 0, hi = ordered.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (ordered[mid] <= bound) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

function trackingDirection({ nav, market, gross, rates, bufferDays }) {
  if (!BUFFER_DAYS.includes(bufferDays)) throw new Error("Use a fixed FX publication buffer");
  const sessions = datedMap(market, "adjustedClose");
  const unit = datedMap(nav, "nav");
  const benchmark = datedMap(gross, "adjustedClose"), currency = datedMap(rates, "cnyPerUsd");
  const dates = [...unit.keys()].filter((date) => sessions.has(date));
  const times = dates.map(Date.parse);
  const sessionTimes = [...sessions.keys()].map(Date.parse);
  const aligned = (date) => benchmark.has(date) && currency.has(date);
  const startValues = dates.map((date, i) => {
    const older = dates[i - LOOKBACK];
    if (!older || !aligned(date) || !aligned(older)) return null;
    const fund = unit.get(date) / unit.get(older);
    const index = benchmark.get(date) / benchmark.get(older);
    const fx = currency.get(date) / currency.get(older);
    return Math.log(fund) - Math.log(index) - Math.log(fx) > EPS ? STATES[0] : STATES[1];
  });
  return ({ date }) => {
    const asOf = Date.parse(date);
    const navCutoff = sessionTimes[rightmost(sessionTimes, asOf - 1) - (NAV_LAG - 1)];
    if (navCutoff === undefined) return null;
    const end = rightmost(times, Math.min(asOf - bufferDays * DAY, navCutoff));
    return end >= LOOKBACK ? startValues[end] : null;
  };
}

module.exports = { BUFFER_DAYS, STATES, trackingDirection };
