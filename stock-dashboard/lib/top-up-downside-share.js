const { priorCloseFeatures } = require("./top-up-entry-payoff");

const WINDOW = 20;

function downsideShare(market, index) {
  if (!Number.isInteger(index) || index < WINDOW || index >= market.length) {
    throw new Error("Downside share needs 20 known log returns");
  }
  let total = 0, negative = 0;
  for (let i = index - WINDOW + 1; i <= index; i++) {
    const now = market[i].adjustedClose, before = market[i - 1].adjustedClose;
    if (!Number.isFinite(now) || !Number.isFinite(before) || now <= 0 || before <= 0) {
      throw new Error("Downside share requires positive prior closes");
    }
    const r = Math.log(now / before), square = r * r;
    total += square;
    if (r < 0) negative += square;
  }
  return total ? negative / total : 0.5;
}

function withDownsideShare(market) {
  const featureAt = priorCloseFeatures(market);
  const index = new Map(market.map(({ date }, i) => [date, i]));
  return (row) => [...featureAt(row), downsideShare(market, index.get(row.priorCloseDate))];
}

module.exports = { downsideShare, withDownsideShare };
