const { priorCloseFeatures } = require("./top-up-entry-payoff");

function previousUsCloseFeatures(market) {
  const available = priorCloseFeatures(market);
  const indices = new Map(market.map(({ date }, i) => [date, i]));
  return (row) => {
    const { date, priorCloseDate } = row;
    const index = indices.get(priorCloseDate);
    if (!(index >= 252) || priorCloseDate >= date || market[index + 1]?.date < date) {
      throw new Error("Lagged payoff features need a verified prior-close anchor and one extra warm-up close");
    }
    // Moving the information cutoff must not move the receipt or valuation date in the replay.
    return available({ date: priorCloseDate, priorCloseDate: market[index - 1].date });
  };
}

function agreeOnAvailableWaits({ fresh, stale, matched }, availability, exact) {
  if (availability !== "fresh" && availability !== "stale") throw new Error("Only known close availability can select a wait");
  const a = stale(), b = availability === "fresh" ? fresh() : matched();
  if (a <= 0 || b <= 0 || (exact && a !== b)) return 0;
  return Math.min(a, b);
}

module.exports = { previousUsCloseFeatures, agreeOnAvailableWaits };
