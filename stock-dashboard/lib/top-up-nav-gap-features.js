const { priorCloseFeatures } = require("./top-up-entry-payoff");

function withLaggedNavContrast(market, nav, lag, mode) {
  if (![2, 3].includes(lag) || !["sameAge", "gap"].includes(mode)) throw new Error("Use a fixed modeled NAV lag and comparison");
  const base = priorCloseFeatures(market);
  const at = new Map(nav.map(({ date }, i) => [date, i]));
  const close = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  return (row) => {
    const x = base(row), end = at.get(row.date) - lag;
    const recent = nav[end], older = nav[end - 5];
    const recentIndex = close.get(recent?.date), olderIndex = close.get(older?.date);
    if (!(older?.nav > 0 && recent?.nav > 0 && recentIndex > 0 && olderIndex > 0 &&
        older.date < recent.date && recent.date < row.date && recent.date <= row.priorCloseDate)) {
      throw new Error("NAV contrast needs strictly prior matched index and NAV endpoints: " + row.date);
    }
    const sameAge = 100 * Math.log(recentIndex / olderIndex);
    return [...x, mode === "gap" ? 100 * Math.log(recent.nav / older.nav) - sameAge : sameAge];
  };
}

module.exports = { withLaggedNavContrast };
