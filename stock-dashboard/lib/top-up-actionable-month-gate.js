const { fitPayoffs, estimatesForWait } = require("./top-up-entry-payoff");
const { fitDirectionPayoffs, probabilityOfPositivePayoff } = require("./top-up-direction-payoff");
const { LAGS, firstActionableDay, postponeFromChoice } = require("./top-up-actionable-payoffs");

const EPS = 1e-8;
const topLag = (values) => LAGS.slice(1).reduce((best, lag, i) =>
  values[i + 1] > values[LAGS.indexOf(best)] + EPS ? lag : best, LAGS[1]);
const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const year = (date) => date.slice(0, 4);
const fitGate = (rows) => fitDirectionPayoffs(rows.map(({ date, x, both }) => ({ date, x, y: [0, both ? 1 : -1] })), [0, 1]);
const predict = (fit, x) => probabilityOfPositivePayoff(fit, x, 1);
const percentile = (value, reference) => average(reference.map((score) => value > score + EPS ? 1 :
  Math.abs(value - score) <= EPS ? 0.5 : 0));

function fitActionableMonthGate(early, late) {
  if (early.length !== late.length || early.some(({ date, y }, i) =>
    date >= late[i].date || y.length !== LAGS.length || late[i].y.length !== LAGS.length)) {
    throw new Error("The month gate needs the same mature funded lots in both cutoff conditions");
  }
  const paired = early.flatMap(({ date, x, y }, i) => {
    if (year(date) !== year(late[i].mark)) return [];
    const both = y.some((p, j) => j > 0 && p > EPS && late[i].y[j] > EPS);
    const averagePayoff = y.map((p, j) => (p + late[i].y[j]) / 2);
    return [{ date, x, both, y: averagePayoff }];
  });
  const years = [...new Set(paired.map(({ date }) => year(date)))];
  if (years.length < 4) throw new Error("The pooled month gate needs four settled training years for year-held-out thresholds");
  const leftOut = years.flatMap((key) => {
    const training = paired.filter(({ date }) => year(date) !== key);
    const fit = fitGate(training), reference = training.map(({ x }) => predict(fit, x));
    return paired.filter(({ date }) => year(date) === key).map((row) => {
      const score = predict(fit, row.x);
      return { ...row, score, rank: percentile(score, reference) };
    });
  });
  const scores = leftOut.map(({ score }) => score).sort((a, b) => a - b);
  const cutoff = scores[Math.ceil(0.8 * scores.length) - 1];
  const selected = leftOut.filter(({ score }) => score > cutoff + EPS);
  const selectedByRank = leftOut.filter(({ rank }) => rank > 0.8);
  const bestFixed = (rows) => rows.length ? topLag(LAGS.map((_, i) => average(rows.map(({ y }) => y[i])))) : null;
  const fixedLag = bestFixed(selected), rankFixedLag = bestFixed(selectedByRank);
  const gate = fitGate(paired), duration = fitPayoffs(paired, LAGS);
  const reference = paired.map(({ x }) => predict(gate, x));
  return {
    trainingLots: paired.length, excludedCrossYearLots: early.length - paired.length, cutoff, fixedLag,
    historicalBothPositive: paired.filter(({ both }) => both).length,
    thresholdMonths: selected.length, thresholdPositiveMonths: selected.filter(({ both }) => both).length,
    rankedDiagnostic: { fixedLag: rankFixedLag, thresholdMonths: selectedByRank.length,
      thresholdPositiveMonths: selectedByRank.filter(({ both }) => both).length },
    choose(x, mode, relativeRank = false) {
      const score = predict(gate, x), lag = relativeRank ? rankFixedLag : fixedLag;
      if (lag === null || (relativeRank ? percentile(score, reference) <= 0.8 : score <= cutoff + EPS)) return 0;
      if (mode === "fixed") return lag;
      const predicted = estimatesForWait(duration, x, false);
      const dynamic = topLag(predicted);
      return mode === "positive" && predicted[LAGS.indexOf(dynamic)] <= EPS ? 0 : dynamic;
    }
  };
}

function pickMonthGateRelease({ days, anchor, protocol, lot, fit, featureAt, mode, relativeRank = false }) {
  const choice = firstActionableDay(days, lot, protocol);
  if (choice === null) return 0;
  if (!anchor || anchor.date > days[0].date) throw new Error("The month gate uses the fixed pre-cutoff snapshot");
  return postponeFromChoice(choice, fit.choose(featureAt(anchor), mode, relativeRank));
}

module.exports = { fitActionableMonthGate, pickMonthGateRelease };
