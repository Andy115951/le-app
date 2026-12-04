const { priorCloseFeatures } = require("./top-up-entry-payoff");
const { parseFredNdxCsv } = require("./top-up-forward");

const LOOKBACK = 5;

function parseFredSoxCsv(input) {
  const csv = input.replace(/^\uFEFF/, "").trim();
  const header = /^(observation_date|DATE),NASDAQSOX(?=\r?\n|$)/;
  if (!header.test(csv)) throw new Error("Expected a FRED NASDAQSOX CSV");
  return parseFredNdxCsv(csv.replace(header, "$1,NASDAQ100"));
}

function withSoxRelativeStrength(market, sox, extraLag = 0) {
  if (![0, 1].includes(extraLag)) throw new Error("Use the latest prior US close or add exactly one session of SOX feature lag");
  const base = priorCloseFeatures(market);
  const indexByDate = new Map(market.map(({ date }, i) => [date, i]));
  const soxByDate = new Map(sox.map(({ date, adjustedClose }) => [date, adjustedClose]));
  return (row) => {
    const x = base(row);
    const index = indexByDate.get(row.priorCloseDate) - extraLag;
    const end = market[index], start = market[index - LOOKBACK];
    const soxEnd = soxByDate.get(end.date), soxStart = soxByDate.get(start.date);
    if (!(soxStart > 0) || !(soxEnd > 0)) {
      throw new Error("SOX feature needs both dated pre-cutoff closes: " + row.date);
    }
    const relative = 100 * (Math.log(soxEnd / soxStart) - Math.log(end.adjustedClose / start.adjustedClose));
    return [...x, relative];
  };
}

module.exports = { parseFredSoxCsv, withSoxRelativeStrength };
