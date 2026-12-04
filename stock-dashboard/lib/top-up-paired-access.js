const { firstActionableDay, postponeFromChoice, LAGS } = require("./top-up-actionable-payoffs");
const { fitPayoffs, chooseWait } = require("./top-up-entry-payoff");

function fitPairedAccess(early, late) {
  if (!early.length || early.length !== late.length || early.some(({ date, y }, i) =>
    date >= late[i].date || y.length !== LAGS.length || late[i].y.length !== LAGS.length)) {
    throw new Error("Pair each on-time training lot with its later access and the same lag menu");
  }
  const map = (fn) => early.map((row, i) => ({ ...row, mark: late[i].mark,
    y: row.y.map((value, j) => fn(value, late[i].y[j])) }));
  return { onTime: fitPayoffs(early, LAGS), mean: fitPayoffs(map((a, b) => (a + b) / 2), LAGS),
    worst: fitPayoffs(map(Math.min), LAGS) };
}

function pickPairedAccessRelease({ days, anchor, protocol, lot, fit, featureAt, margin }) {
  const choice = firstActionableDay(days, lot, protocol);
  if (choice === null) return 0;
  if (!anchor || anchor.date > days[0].date) throw new Error("The fixed funding snapshot must not postdate either access lane");
  return postponeFromChoice(choice, chooseWait(fit, featureAt(anchor), margin, false, LAGS));
}

module.exports = { fitPairedAccess, pickPairedAccessRelease };
