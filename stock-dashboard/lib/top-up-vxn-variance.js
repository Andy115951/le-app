const LOOKBACK = 22, ANNUAL_SESSIONS = 252;

function varianceFeatureMaps(rows, market, { observations }, ranks) {
  const indices = new Map(market.map(({ date }, i) => [date, i]));
  const vxn = new Map(observations.map(({ date, value }) => [date, value]));
  const implied = new Map(), gaps = new Map();
  for (const { date, priorCloseDate } of rows) {
    const latest = indices.get(priorCloseDate);
    if (latest === undefined || priorCloseDate >= date || market[latest + 1]?.date < date) {
      throw new Error("Variance features need the latest strictly prior Nasdaq close");
    }
    const terms = [1, 0].map((lag, column) => {
      const i = latest - lag;
      const observed = vxn.get(market[i]?.date);
      if (i < LOOKBACK || !Number.isFinite(ranks.get(date)?.[column]) || !(Number.isFinite(observed) && observed > 0)) return null;
      // VXN is quoted in annualized percentage volatility; use the same squared units for both terms.
      let dailySquareSum = 0;
      for (let j = i - LOOKBACK + 1; j <= i; j++) {
        const a = market[j - 1].adjustedClose, b = market[j].adjustedClose;
        if (![a, b].every((value) => Number.isFinite(value) && value > 0)) throw new Error("Invalid Nasdaq close for variance");
        dailySquareSum += (100 * Math.log(b / a)) ** 2;
      }
      const riskNeutral = observed ** 2;
      return { implied: riskNeutral, gap: riskNeutral - ANNUAL_SESSIONS * dailySquareSum / LOOKBACK };
    });
    implied.set(date, terms.map((row) => row?.implied ?? null));
    gaps.set(date, terms.map((row) => row?.gap ?? null));
  }
  return { implied, gaps };
}

module.exports = { varianceFeatureMaps, LOOKBACK, ANNUAL_SESSIONS };
