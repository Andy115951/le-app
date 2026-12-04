const { fitPayoffs, estimatesForWait, bestWaitIndex } = require("./top-up-entry-payoff");
const { fitDirectionPayoffs, estimateDirectionPayoffs } = require("./top-up-direction-payoff");

const WAIT_LAGS = [0, 5];
const VOL_FLOOR = 0.5;
const VARIANTS = ["direct", "direction", "scaledDirect", "scaledDirection"];

function waitScale(features) {
  if (!Array.isArray(features) || features.length !== 4 || !features.every(Number.isFinite) || features[2] < 0) {
    throw new Error("Use the four known price features including realized volatility in percentage points");
  }
  return Math.max(VOL_FLOOR, features[2]);
}

function fitVolatilityScaledWait(samples) {
  const scaled = samples.map((row) => {
    const factor = waitScale(row.x);
    return { ...row, y: row.y.map((value) => value / factor) };
  });
  const direct = fitPayoffs(samples, WAIT_LAGS);
  const scaledDirect = fitPayoffs(scaled, WAIT_LAGS);
  return { direct, direction: fitDirectionPayoffs(samples, WAIT_LAGS, direct), scaledDirect,
    scaledDirection: fitDirectionPayoffs(scaled, WAIT_LAGS, scaledDirect) };
}

function predictVolatilityScaledWait(model, x) {
  const factor = waitScale(x);
  return {
    direct: estimatesForWait(model.direct, x, false),
    direction: estimateDirectionPayoffs(model.direction, x),
    scaledDirect: estimatesForWait(model.scaledDirect, x, false).map((value) => value * factor),
    scaledDirection: estimateDirectionPayoffs(model.scaledDirection, x).map((value) => value * factor)
  };
}

function chooseVolatilityScaledWait(model, x, key, margin) {
  if (!VARIANTS.includes(key) || !Number.isFinite(margin) || margin < 0) {
    throw new Error("Use a fixed five-day model and a nonnegative margin in unscaled percentage points");
  }
  return WAIT_LAGS[bestWaitIndex(predictVolatilityScaledWait(model, x)[key], margin)];
}

module.exports = { WAIT_LAGS, VOL_FLOOR, VARIANTS, waitScale, fitVolatilityScaledWait, predictVolatilityScaledWait,
  chooseVolatilityScaledWait };
