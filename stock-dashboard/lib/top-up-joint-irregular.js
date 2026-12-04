const { pairedFundCalendars } = require("./top-up-fund-nav-transfer");
const { auditJointPaydays } = require("./top-up-joint-paydays");
const { priorDrawdowns, firstPullbackLag, WAIT } = require("./top-up-pullback-ladder");
const { fundingSchedule } = require("./top-up-local-reset-review");

const DAYS = Array.from({ length: 28 }, (_, i) => i + 1), TRIALS = 12000, EPS = 1e-8;
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

function terminalPercent(months, choices) {
  let baseline = 0, added = 0;
  for (const [i, month] of months.entries()) {
    const { units, effect } = month[choices[i]];
    baseline += units;
    added += effect;
  }
  return 100 * added / baseline;
}

function arrivalExtrema(months) {
  if (!months.length || months.some((options) => !options.length || options.some(({ units, effect }) =>
    !Number.isFinite(units) || units <= 0 || !Number.isFinite(effect)))) throw new Error("Require positive matched units on all modeled arrivals");
  const ratios = months.flatMap((row) => row.map(({ units, effect }) => effect / units));
  const find = (higher) => {
    let lo = Math.min(...ratios), hi = Math.max(...ratios);
    for (let i = 0; i < 60; i++) {
      const at = (lo + hi) / 2;
      // With unshared quota, each month can independently minimize or maximize excess minus target units.
      const net = months.reduce((sum, options) => sum + higher(...options.map(({ units, effect }) => effect - at * units)), 0);
      if (net > 0) lo = at;
      else hi = at;
    }
    return 100 * ((lo + hi) / 2);
  };
  return { minPercent: find(Math.min), maxPercent: find(Math.max) };
}

function randomPathMaker() {
  let seed = 0x17a5c93d;
  return () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return Math.floor((seed >>> 0) / 2 ** 32 * DAYS.length);
  };
}

function samplePair(first, other) {
  const next = randomPathMaker();
  const samples = [[], []];
  let bothPositive = 0;
  for (let run = 0; run < TRIALS; run++) {
    const choices = first.map(next);
    const values = [terminalPercent(first, choices), terminalPercent(other, choices)];
    if (values.every((edge) => edge > EPS)) bothPositive++;
    values.forEach((edge, i) => samples[i].push(edge));
  }
  return { bothPositive, byFund: samples.map((values) => {
    values.sort((a, b) => a - b);
    const quantile = (q) => values[Math.floor((values.length - 1) * q)];
    return { meanPercent: mean(values), quantile10Percent: quantile(0.1), medianPercent: quantile(0.5), quantile90Percent: quantile(0.9) };
  }) };
}

function buildChoices(rows, depths, period) {
  const cutoff = rows.findIndex(({ date }) => date === period.mark);
  const nominal = DAYS.map((day) => fundingSchedule(rows, `${period.start}-01-01`, period.mark, String(day).padStart(2, "0"))
    .filter(({ nominal }) => Number(nominal.slice(0, 4)) <= period.end));
  if (nominal.some((lane) => lane.length !== period.fundingMonths)) throw new Error("All dates need the same fully settled months");
  return nominal[0].map(({ nominal: date }, i) => nominal.map((lane) => {
    const { index, nominal: thisDate } = lane[i];
    if (thisDate.slice(0, 7) !== date.slice(0, 7) || index + WAIT > cutoff) throw new Error("Every date must match the funding month and mark");
    const release = index + firstPullbackLag(depths, index, 1);
    const units = 1 / rows[index].nav;
    return { units, effect: 0.5 * (1 / rows[release].nav - units) };
  }));
}

function auditJointIrregular(options) {
  const { market, cathay, guangfa } = options, original = auditJointPaydays(options);
  const paired = pairedFundCalendars({ reference: cathay, other: guangfa, from: "2013-01-01", through: original.through });
  const depths = priorDrawdowns(paired.rows[0], market);
  const replay = (period) => {
    const byFund = paired.rows.map((rows) => buildChoices(rows, depths, period));
    for (const point of period.policies.fixedShallow1.byDay) {
      // The same date every month must reproduce the fixed-arrival report on both bases.
      const scores = byFund.map((months) => terminalPercent(months, months.map(() => point.day - 1)));
      if (Math.abs(scores[0] - point.cathay) > EPS || Math.abs(scores[1] - point.guangfa) > EPS) {
        throw new Error("Arrival sampling must reproduce all 28 fixed phases first");
      }
    }
    return { start: period.start, end: period.end, mark: period.mark, months: period.fundingMonths,
      uniformNominalDays: samplePair(...byFund), extremaSeparateFundSchedules: byFund.map(arrivalExtrema) };
  };
  return { scope: "same_historical_market_synthetic_date_paths_not_independent_trials", through: original.through,
    trials: TRIALS, days: DAYS, full: replay(original.full), fiveYears: original.fiveYears.map(replay) };
}

module.exports = { auditJointIrregular, arrivalExtrema, terminalPercent };
