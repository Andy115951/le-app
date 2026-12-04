const { estimatesForWait, bestWaitIndex, priorCloseFeatures } = require("./top-up-entry-payoff");
const { pairedFundCalendars } = require("./top-up-fund-nav-transfer");
const { fundingSchedule } = require("./top-up-local-reset-review");

const WEIGHTS = [0, 0.25, 0.5, 0.75, 1], MARGINS = [0, 0.1], EPS = 1e-9;
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

function blendedWait({ daily, monthly }, x, lags, monthlyWeight, margin = 0) {
  const a = estimatesForWait(daily, x, false);
  const b = estimatesForWait(monthly, x, false);
  const estimates = a.map((value, i) => (1 - monthlyWeight) * value + monthlyWeight * b[i]);
  return lags[bestWaitIndex(estimates, margin)];
}

function scoreBlend(paths, model, menu, lags) {
  if (paths.some(({ from }) => from <= model.through)) throw new Error("Calibration must follow training settlement");
  return menu.map(({ monthlyWeight, margin }) => {
    const periods = paths.map(({ from, mark, receipts, navs }) => {
      const choices = receipts.map(({ x }) => blendedWait(model, x, lags, monthlyWeight, margin));
      return { from, mark, waits: choices.filter(Boolean).length,
        edgesPercent: navs.map((nav) => {
          let baseline = 0, excess = 0;
          receipts.forEach(({ index }, i) => {
            const full = 1 / nav[index].nav;
            baseline += full;
            excess += 0.5 * (1 / nav[index + choices[i]].nav - full);
          });
          return 100 * excess / baseline;
        }) };
    });
    const values = periods.flatMap(({ edgesPercent }) => edgesPercent);
    return { monthlyWeight, margin, periods, meanPercent: mean(values), worstPercent: Math.min(...values) };
  });
}

function chooseBlend(scores, key) {
  return scores.reduce((best, row) => row[key] > (best?.[key] ?? 0) + EPS ? row : best, null);
}

function makeCalibrationPath({ market, cathay, guangfa, from, through, markDelay }) {
  const { calendar, rows } = pairedFundCalendars({ reference: cathay, other: guangfa, from, through });
  if (calendar.at(-1) !== through) throw new Error("Calibration requires an exact common settlement endpoint");
  const featureAt = priorCloseFeatures(market);
  let known = -1;
  const receipts = fundingSchedule(rows[0], from, through, "28").map(({ index }) => {
    const date = calendar[index];
    while (market[known + 1]?.date < date) known++;
    if (!market[known] || !calendar[index + markDelay]) throw new Error("A calibrated receipt must have prior and final prices");
    return { index, x: featureAt({ date, priorCloseDate: market[known].date }) };
  });
  if (!receipts.length) throw new Error("Calibration needs fully settled monthly receipts");
  return { from, mark: calendar[receipts.at(-1).index + markDelay], receipts, navs: rows };
}

function calibrateDay28Blend({ market, cathay, guangfa, model, lags, markDelay }) {
  const blocks = [
    { from: "2020-01-01", through: "2021-12-31" },
    { from: "2022-01-01", through: "2023-08-31" }
  ];
  const paths = blocks.map((block) => makeCalibrationPath({ market, cathay, guangfa, ...block, markDelay }));
  const scores = scoreBlend(paths, model, WEIGHTS.flatMap((monthlyWeight) => MARGINS.map((margin) => ({ monthlyWeight, margin }))), lags);
  return { windows: paths.map(({ from, mark, receipts }) => ({ from, mark, months: receipts.length })),
    valuations: ["cathay", "guangfa"], meanChoice: chooseBlend(scores, "meanPercent"),
    robustChoice: chooseBlend(scores, "worstPercent"), candidates: scores };
}

module.exports = { blendedWait, chooseBlend, scoreBlend, calibrateDay28Blend };
