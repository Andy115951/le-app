const { attachShortWaitSignals } = require("./top-up-short-wait");

const LOOKBACK = 20, MULTIPLE = 2;

function attachNormalizedDrop(rows, market) {
  const returns = market.map(({ adjustedClose }, i) => i ? (adjustedClose / market[i - 1].adjustedClose - 1) * 100 : null);
  const history = new Map(market.map(({ date }, i) => {
    if (i <= LOOKBACK) return [date, null];
    const prior = returns.slice(i - LOOKBACK, i), avg = prior.reduce((sum, n) => sum + n, 0) / LOOKBACK;
    const sigmaPercent = Math.sqrt(prior.reduce((sum, n) => sum + (n - avg) ** 2, 0) / (LOOKBACK - 1));
    return [date, { sigmaPercent, normalizedDrop: sigmaPercent > 0 && returns[i] <= -MULTIPLE * sigmaPercent }];
  }));
  return attachShortWaitSignals(rows, market).map((row) => {
    const past = history.get(row.priorCloseDate);
    if (!past) throw new Error("The drop signal requires 20 complete earlier returns before the signal day");
    return { ...row, ...past };
  });
}

module.exports = { attachNormalizedDrop, LOOKBACK, MULTIPLE };
