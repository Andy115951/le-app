const { isDate } = require("./drawdown-vxn-study");
const { parseFredNdxCsv } = require("./top-up-forward");

const STATES = ["weightedAhead", "equalNotBehind"];
const SESSION_LAGS = [1, 2];
const LOOKBACK = 5;

function parseNdxeCsv(data) {
  const header = /^(observation_date|DATE),NASDAQNDXE\r?\n/;
  const csv = data.replace(/^\uFEFF/, "");
  if (!header.test(csv)) throw new Error("Expected an official NASDAQNDXE price-index export");
  return parseFredNdxCsv(csv.replace(header, "observation_date,NASDAQ100\n"));
}

function leadershipReturns(market, equal, lag, allowedLags, requireLatest = false) {
  const valid = (rows) => rows?.length && rows.every(({ date, adjustedClose }, i) =>
    isDate(date) && Number.isFinite(adjustedClose) && adjustedClose > 0 && (!i || rows[i - 1].date < date));
  if (!allowedLags.includes(lag) || !valid(market) || !valid(equal)) throw new Error("Use aligned positive, ordered index histories and a declared session lag");
  const equalByDate = new Map(equal.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const fit = new Map(market.map(({ date }, i) => {
    const end = i - lag, start = end - LOOKBACK;
    if (start < 0) return [date, null];
    const dates = market.slice(start, end + 1);
    if (!dates.every((row) => equalByDate.has(row.date))) return [date, null];
    const weighted = dates.at(-1).adjustedClose / dates[0].adjustedClose;
    const broad = equalByDate.get(dates.at(-1).date) / equalByDate.get(dates[0].date);
    return [date, [weighted, broad]];
  }));
  const nextSessionAt = requireLatest ? new Map(market.slice(0, -1).map(({ date }, i) => [date, market[i + 1].date])) : null;
  return ({ date, priorCloseDate }) => {
    if (priorCloseDate >= date || !fit.has(priorCloseDate)) throw new Error("Leadership must be computed on closes strictly before funding");
    if (nextSessionAt?.get(priorCloseDate) < date) throw new Error("Breadth must use the latest strictly prior close");
    return fit.get(priorCloseDate);
  };
}

function leadershipDirection(market, equal, lag) {
  const returnsAt = leadershipReturns(market, equal, lag, SESSION_LAGS);
  return (row) => {
    const pair = returnsAt(row);
    return pair ? (pair[0] > pair[1] ? STATES[0] : STATES[1]) : null;
  };
}

function breadthSpread(market, equal, lag) {
  const returnsAt = leadershipReturns(market, equal, lag, [0, 1], true);
  return (row) => {
    const pair = returnsAt(row);
    return pair ? 100 * (Math.log(pair[1]) - Math.log(pair[0])) : null;
  };
}

module.exports = { STATES, SESSION_LAGS, leadershipDirection, breadthSpread, parseNdxeCsv };
