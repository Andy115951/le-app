const { prepareSouthernDealing, reserveModeledDca } = require("./qdii-southern-minimum-study");
const { attachShortWaitSignals } = require("./top-up-short-wait");
const { replaySingleRelease } = require("./qdii-southern-entry-attribution");
const { priorCloseFeatures, fitPayoffs, estimatesForWait } = require("./top-up-entry-payoff");
const { releaseMatrix } = require("./top-up-normalized-one-day-ceiling");

const LAGS = [0, 1, 2, 3, 4, 5];
const WINDOWS = [["2015-01-01", "2019-12-31"], ["2020-01-01", "2023-12-31"]];
const EPS = 1e-8;
const winner = (values) => values.reduce((best, value, i) => value > values[best] + EPS ? i : best, 0);

function fitOutcomeControls(samples) {
  const payoff = fitPayoffs(samples, LAGS);
  const topAction = fitPayoffs(samples.map((row) => {
    const best = winner(row.y);
    return { ...row, y: LAGS.map((lag) => Number(lag === best)) };
  }), LAGS);
  return { payoff, topAction };
}

function settledReleaseSamples(training, featureAt, protocol) {
  return training.slice(0, -protocol.waitSessions).flatMap((row, i) => {
    const span = training.slice(i, i + protocol.waitSessions + 1);
    const values = LAGS.map((lag) => replaySingleRelease(span, lag, protocol));
    if (values.some(({ investedCents }) => investedCents !== protocol.budgetCents)) return [];
    const x = featureAt(row);
    if (!x) return [];
    return [{ date: row.date, x, y: values.map(({ valueCents }) => (valueCents / values[0].valueCents - 1) * 100) }];
  });
}

function fitSouthernActionControl({ market, nav, protocol }) {
  const prices = market.filter(({ date }) => date !== "2019-04-19");
  const featureAt = priorCloseFeatures(prices);
  return { featureAt, fits: WINDOWS.map(([from, through]) => {
    const { rows } = prepareSouthernDealing({ market: prices, nav, from, through, protocol });
    const training = reserveModeledDca(attachShortWaitSignals(rows, prices), protocol.ordinaryCents, 20000, 100);
    const samples = settledReleaseSamples(training, featureAt, protocol);
    return { from, through, ...fitOutcomeControls(samples) };
  }) };
}

function scoreActionControl(matrix, choices) {
  const oracle = matrix.lots.map(({ values }) => winner(values));
  const picked = matrix.score(choices);
  const hindsight = matrix.score(oracle).edgeVsEarliestPercent;
  const revert = choices.flatMap((lag, i) => lag ? [matrix.score(choices.map((choice, j) => i === j ? 0 : choice))
    .edgeVsEarliestPercent] : []);
  return { ...picked,
    oracleHits: matrix.lots.filter(({ values }, i) => Math.abs(values[choices[i]] - values[oracle[i]]) <= EPS).length,
    capturedOracleFraction: hindsight > EPS ? picked.edgeVsEarliestPercent / hindsight : null,
    worstCancelOneWaitPercent: Math.min(picked.edgeVsEarliestPercent, ...revert) };
}

function replayActionControls(plan, protocol, models) {
  const deposits = plan.filter(({ deposit }) => deposit);
  const matrix = releaseMatrix(plan, deposits.map(() => false), protocol, LAGS.at(-1));
  if (matrix.failure) return matrix.failure;
  return { status: "priced", mark: matrix.mark, lots: deposits.length, principalCents: matrix.principalCents,
    earliest: scoreActionControl(matrix, deposits.map(() => 0)),
    vintages: Object.fromEntries(models.fits.map(({ from, through, payoff, topAction }) => {
      if (through >= deposits[0].date) throw new Error("Training labels must be settled before the first tested purchase");
      const x = deposits.map(models.featureAt);
      const policy = {
        rawFrequency: x.map(() => winner(topAction.intercepts)),
        mostLikelyBestDay: x.map((row) => winner(estimatesForWait(topAction, row, false))),
        expectedShareGain: x.map((row) => winner(estimatesForWait(payoff, row, false))),
        expectedGainAbove10Bps: x.map((row) => {
          const estimates = estimatesForWait(payoff, row, false), lag = winner(estimates);
          return estimates[lag] > 0.1 + EPS ? lag : 0;
        })
      };
      return [from + "/" + through, { trainingLots: payoff.trainingLots,
        policies: Object.fromEntries(Object.entries(policy).map(([key, choices]) => [key, scoreActionControl(matrix, choices)])) }];
    })) };
}

module.exports = { LAGS, WINDOWS, settledReleaseSamples, fitOutcomeControls, fitSouthernActionControl, scoreActionControl, replayActionControls };
