const { priorCloseFeatures } = require("./top-up-entry-payoff");

const DAY = 86400000, MODES = ["sameAge", "raw", "fx", "adjusted"];

function withBufferedNavFx(market, nav, rates, buffer, mode) {
  if (![14, 21].includes(buffer) || !MODES.includes(mode)) throw new Error("Use a predefined FX buffer and NAV comparison");
  const base = priorCloseFeatures(market);
  const indices = new Map(nav.map(({ date }, i) => [date, i]));
  const ndx = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  let fxIndex = -1;
  const rows = nav.map((row) => {
    const day = Date.parse(row.date);
    while (rates[fxIndex + 1]?.date <= row.date) fxIndex++;
    const rate = rates[fxIndex];
    return { ...row, day, index: ndx.get(row.date), fx: rate && day - Date.parse(rate.date) <= 4 * DAY ? rate.cnyPerUsd : null };
  });
  return (row) => {
    const x = base(row), cutoff = Date.parse(row.date) - buffer * DAY;
    let end = indices.get(row.date) - 3;
    while (rows[end]?.day > cutoff) end--;
    const later = rows[end], earlier = rows[end - 5];
    if (!(earlier?.nav > 0 && later?.nav > 0 && earlier.index > 0 && later.index > 0 &&
        earlier.fx > 0 && later.fx > 0 && earlier.day < later.day && later.day <= cutoff)) {
      throw new Error("Need buffered matched NAV, Nasdaq and FX endpoints: " + row.date);
    }
    const sameAge = 100 * Math.log(later.index / earlier.index);
    const fx = 100 * Math.log(later.fx / earlier.fx);
    const raw = 100 * Math.log(later.nav / earlier.nav) - sameAge;
    return [...x, { sameAge, fx, raw, adjusted: raw - fx }[mode]];
  };
}

module.exports = { withBufferedNavFx };
