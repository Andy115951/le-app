const { cashProfile, calibrateCashMix, fitCashDuration, compareCashDuration } = require("./top-up-cash-duration-control");
const { releaseLag } = require("./top-up-sequential-stop");

const MAX_LAG = 5;
const signalLags = (plan, model, direction) => plan.flatMap(({ deposit }, i) => deposit ?
  [releaseLag(plan.slice(i, i + MAX_LAG).map(direction), model.rules)] : []);

function fitSequentialCashControl(plan, model, direction, protocol) {
  return fitCashDuration(plan, protocol, signalLags(plan, model, direction));
}

function compareSequentialCashControl(fit, plan, model, direction, protocol) {
  if (fit.status !== "matched") return fit;
  return compareCashDuration(fit, plan, protocol, signalLags(plan, model, direction));
}

module.exports = { cashProfile, calibrateCashMix, fitSequentialCashControl, compareSequentialCashControl };
