const { isDate } = require("./drawdown-vxn-study");

const MARGINS = [0, 0.05, 0.10, 0.20], EPS = 1e-8;
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const quarter = (date) => Math.ceil(Number(date.slice(5, 7)) / 3);

function summarizeMargin(rows, margin) {
  const executed = margin === null ? [] : rows.filter(({ predicted }) => predicted > margin + EPS);
  const wins = executed.filter(({ realized }) => realized > EPS);
  const losses = executed.filter(({ realized }) => realized < -EPS);
  const win = mean(wins.map(({ realized }) => realized));
  const loss = mean(losses.map(({ realized }) => -realized));
  const total = executed.reduce((sum, row) => sum + row.realized, 0);
  const activeQuarters = new Set(executed.map(({ date }) => quarter(date))).size;
  const leaveQuarter = [1, 2, 3, 4].map((q) => {
    const trades = executed.filter(({ date }) => quarter(date) !== q);
    const count = rows.filter(({ date }) => quarter(date) !== q).length;
    return count ? trades.reduce((sum, row) => sum + row.realized, 0) / count : null;
  });
  return { margin, opportunities: rows.length, waits: executed.length, wins: wins.length, losses: losses.length,
    edgeVsEarliestPercent: rows.length ? total / rows.length : null,
    meanPredictedOnWaitPercent: mean(executed.map(({ predicted }) => predicted)),
    meanRealizedOnWaitPercent: mean(executed.map(({ realized }) => realized)),
    nonTieHistoricalWinPercent: wins.length + losses.length ? 100 * wins.length / (wins.length + losses.length) : null,
    breakEvenNonTieWinPercent: win !== null && loss !== null ? 100 * loss / (win + loss) : null,
    activeQuarters, worstWithoutQuarterPercent: leaveQuarter.every(Number.isFinite) ? Math.min(...leaveQuarter) : null };
}

function chooseCalibratedMargins(rows) {
  const year = isDate(rows[0]?.date) ? rows[0].date.slice(0, 4) : null;
  if (rows.some(({ date, predicted, realized }) => !isDate(date) || date.slice(0, 4) !== year ||
      ![predicted, realized].every(Number.isFinite))) {
    throw new Error("Calibrate on one year of finite paired forecasts and mature outcomes");
  }
  const candidates = MARGINS.map((margin) => summarizeMargin(rows, margin));
  const rank = (eligible) => candidates.reduce((best, arm) => {
    if (!(arm.edgeVsEarliestPercent > EPS) || !eligible(arm)) return best;
    return !best || arm.edgeVsEarliestPercent > best.edgeVsEarliestPercent + EPS ||
      (Math.abs(arm.edgeVsEarliestPercent - best.edgeVsEarliestPercent) <= EPS && arm.margin > best.margin) ? arm : best;
  }, null);
  const meanWinner = rank(() => true);
  const allQuartersCovered = new Set(rows.map(({ date }) => quarter(date))).size === 4;
  const quarterWinner = rank((arm) => arm.waits >= 12 && arm.activeQuarters >= 3 && arm.worstWithoutQuarterPercent > EPS &&
    allQuartersCovered);
  return { candidates, meanMargin: meanWinner?.margin ?? null, quarterRobustMargin: quarterWinner?.margin ?? null };
}

module.exports = { MARGINS, chooseCalibratedMargins, summarizeMargin };
