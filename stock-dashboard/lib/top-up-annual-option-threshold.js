const { fitPayoffs, estimatesForWait } = require("./top-up-entry-payoff");

const MONTHS = 12;

function reservationValues(observations, horizon = MONTHS - 1) {
  if (!Number.isInteger(horizon) || horizon < 0 || horizon >= MONTHS || !observations.length ||
      observations.some(({ score, weight }) => !Number.isFinite(score) || !Number.isFinite(weight) || weight <= 0)) {
    throw new Error("A reservation threshold needs finite weighted forecasts and remaining calendar months");
  }
  const weight = observations.reduce((sum, row) => sum + row.weight, 0);
  const values = [0];
  for (let k = 1; k <= horizon; k++) {
    const keep = values[k - 1];
    values.push(keep + observations.reduce((sum, row) => sum + row.weight * Math.max(0, row.score - keep), 0) / weight);
  }
  return values;
}

function fitAnnualReservation(samples, margin) {
  if (!Number.isFinite(margin) || margin < 0) throw new Error("Require a known prediction margin");
  const settled = samples.filter(({ date, mark }) => mark.slice(0, 4) === date.slice(0, 4));
  const years = [...new Set(settled.map(({ date }) => date.slice(0, 4)))];
  if (years.length < 4) throw new Error("Cross-fitted reservation values need at least four settled years");
  const predictions = years.flatMap((year) => {
    const train = fitPayoffs(settled.filter(({ date }) => !date.startsWith(year)), [0, 5]);
    const holdout = settled.filter(({ date }) => date.startsWith(year));
    return holdout.map(({ x }) => ({ score: estimatesForWait(train, x, false)[1] - margin,
      weight: 1 / (years.length * holdout.length) }));
  });
  const continuationByRemainingMonthCount = reservationValues(predictions);
  const flat = continuationByRemainingMonthCount.reduce((sum, value) => sum + value, 0) / MONTHS;
  return { crossFitRows: predictions.length, crossFitYears: years, baseMarginPoints: margin,
    continuationByRemainingMonthCount, flatReservationPoints: flat };
}

function compareReservation(forecast, nominalMonth, model) {
  const date = /^\d{4}-(0[1-9]|1[0-2])$/.exec(nominalMonth);
  if (!date || !Number.isFinite(forecast)) throw new Error("Need the funded nominal month and a finite pre-cutoff forecast");
  const net = forecast - model.baseMarginPoints, remaining = MONTHS - Number(date[1]);
  return { optionValue: net > model.continuationByRemainingMonthCount[remaining] + 1e-8,
    flatOptionValue: net > model.flatReservationPoints + 1e-8 };
}

module.exports = { reservationValues, fitAnnualReservation, compareReservation };
