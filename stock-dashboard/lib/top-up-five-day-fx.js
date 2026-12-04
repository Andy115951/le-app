const { isDate } = require("./drawdown-vxn-study");
const { conditionalLag, learnConditionalLag, scoreConditionalLag } = require("./top-up-five-day-conditioning");

const DAY = 86400000;
const LOOKBACK = 5;
const MAX_STALE_DAYS = 7;
const MAX_COMPARISON_SPAN_DAYS = 14;
const PUBLICATION_LAGS = [14, 21];
const FX_STATES = ["usdUp", "usdNotUp"];

function fxMove(rates, delay) {
  if (!PUBLICATION_LAGS.includes(delay) || !rates?.length || rates.some(({ date, cnyPerUsd }, i) =>
    !isDate(date) || (i && rates[i - 1].date >= date) || !Number.isFinite(cnyPerUsd) || cnyPerUsd <= 0)) {
    throw new Error("Use ordered positive FX observations and a declared publication buffer");
  }
  const times = rates.map(({ date }) => Date.parse(date));
  return ({ date }) => {
    const usableThrough = Date.parse(date) - delay * DAY;
    const i = times.findLastIndex((time) => time <= usableThrough);
    if (i < LOOKBACK || usableThrough - times[i] > MAX_STALE_DAYS * DAY ||
        times[i] - times[i - LOOKBACK] > MAX_COMPARISON_SPAN_DAYS * DAY) return null;
    return 100 * Math.log(rates[i].cnyPerUsd / rates[i - LOOKBACK].cnyPerUsd);
  };
}

function fxDirection(rates, delay) {
  const move = fxMove(rates, delay);
  return (day) => {
    const change = move(day);
    return change === null ? null : change > 0 ? "usdUp" : "usdNotUp";
  };
}

const learnFxAdjustment = (plan, parent, direction, fx, protocol) => learnConditionalLag(plan, parent, direction, fx, FX_STATES, protocol);
const fxAdjustedLag = (model, { direction, fx }) => conditionalLag(model, { direction, indicator: fx });
const scoreFxAdjustment = scoreConditionalLag;

module.exports = { PUBLICATION_LAGS, fxAdjustedLag, fxDirection, fxMove, learnFxAdjustment, scoreFxAdjustment };
