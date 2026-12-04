const { priorCloseFeatures } = require("./top-up-entry-payoff");
const { parseFredNdxCsv } = require("./top-up-forward");

const LOOKBACK = 20;

function parseFredCompositeCsv(input) {
  const csv = input.replace(/^\uFEFF/, "").trim();
  const header = /^(observation_date|DATE),NASDAQCOM(?=\r?\n|$)/;
  if (!header.test(csv)) throw new Error("Expected a FRED NASDAQCOM CSV");
  return parseFredNdxCsv(csv.replace(header, "$1,NASDAQ100"));
}

function withCompositeRelativeStrength(market, composite) {
  const base = priorCloseFeatures(market);
  const index = new Map(market.map(({ date }, i) => [date, i]));
  const closes = new Map(composite.map(({ date, adjustedClose }) => [date, adjustedClose]));
  return (row) => {
    const x = base(row);
    const latest = index.get(row.priorCloseDate);
    const end = closes.get(row.priorCloseDate);
    const start = closes.get(market[latest - LOOKBACK].date);
    if (!(start > 0) || !(end > 0)) {
      throw new Error("NASDAQCOM needs exact matched closes before the modeled cutoff: " + row.date);
    }
    return [...x, x[1] - 100 * Math.log(end / start)];
  };
}

module.exports = { parseFredCompositeCsv, withCompositeRelativeStrength };
