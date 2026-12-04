function summarizeOneDayValue(pairs, { equalLotWeight = false } = {}) {
  let reference = 0, favorable = 0, unfavorable = 0, beneficialLots = 0, harmfulLots = 0;
  for (const { earliestValue, nextDayValue } of pairs) {
    if (!Number.isFinite(earliestValue) || earliestValue <= 0 || !Number.isFinite(nextDayValue) || nextDayValue <= 0) {
      throw new Error("One-day decisions require two positive values at a common mark");
    }
    const scale = equalLotWeight ? earliestValue : 1;
    reference += earliestValue / scale;
    const edge = (nextDayValue - earliestValue) / scale;
    if (Math.abs(edge) <= 1e-12 * earliestValue / scale) continue;
    if (edge > 0) { favorable += edge; beneficialLots++; }
    else { unfavorable -= edge; harmfulLots++; }
  }
  const payoff = favorable + unfavorable;
  const percent = (v) => reference ? v / reference * 100 : null;
  // Hypothetical sensitivity: the same correct-choice rate on each payoff side, independent of payoff size.
  const atHalfPercent = payoff ? (unfavorable + 0.005 * reference) / payoff : null;
  return {
    lots: pairs.length, beneficialLots, harmfulLots, tiedLots: pairs.length - beneficialLots - harmfulLots,
    upperExtraPercent: percent(favorable), lowerExtraPercent: percent(-unfavorable),
    fixedWaitExtraPercent: percent(favorable - unfavorable),
    symmetricBreakEvenPercent: payoff ? unfavorable / payoff * 100 : null,
    symmetricAccuracyForHalfPercentExtraEdge: atHalfPercent !== null && atHalfPercent <= 1 ? atHalfPercent * 100 : null
  };
}

module.exports = { summarizeOneDayValue };
