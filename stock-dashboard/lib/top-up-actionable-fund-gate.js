const { bestWaitIndex } = require("./top-up-entry-payoff");
const { LAGS } = require("./top-up-actionable-payoffs");

const EPS = 1e-8;

function selectFundGate({ joint, funds, margin }) {
  if (funds.length !== 2 || !Number.isFinite(margin) || margin < 0 ||
      [joint, ...funds].some((row) => row.length !== LAGS.length || row.some((value) => !Number.isFinite(value)))) {
    throw new Error("Use matched net forecasts for both funds and a nonnegative hurdle");
  }
  const weakest = LAGS.map((_, i) => Math.min(...funds.map((row) => row[i])));
  const reference = bestWaitIndex(joint, margin);
  const allows = (estimate) => estimate > margin + EPS;
  return {
    reference: LAGS[reference],
    oneMean: allows(joint[1]) ? LAGS[1] : 0,
    oneBoth: allows(weakest[1]) ? LAGS[1] : 0,
    confirm: reference && allows(weakest[reference]) ? LAGS[reference] : 0,
    maximin: LAGS[bestWaitIndex(weakest, margin)]
  };
}

module.exports = { selectFundGate };
