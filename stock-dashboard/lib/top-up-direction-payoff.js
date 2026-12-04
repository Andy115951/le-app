const { fitPayoffs, bestWaitIndex, solveRidge } = require("./top-up-entry-payoff");

const EPS = 1e-9, PENALTY = 1, MAX_STEPS = 40;
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const sigmoid = (logit) => 1 / (1 + Math.exp(-logit));

function fitProbability(xs, outcomes, weights, rate) {
  let beta = [Math.log(rate / (1 - rate)), ...xs[0].slice(1).map(() => 0)];
  for (let step = 0; step < MAX_STEPS; step++) {
    const probabilities = xs.map((x) => sigmoid(dot(x, beta)));
    const gradient = beta.map((value, j) => xs.reduce((sum, x, i) =>
      sum + weights[i] * (outcomes[i] - probabilities[i]) * x[j], j ? -PENALTY * value : 0));
    const information = beta.map((_, j) => beta.map((__, k) => xs.reduce((sum, x, i) =>
      sum + weights[i] * probabilities[i] * (1 - probabilities[i]) * x[j] * x[k], j && j === k ? PENALTY : 0)));
    const delta = solveRidge(information, gradient);
    beta = beta.map((value, j) => value + delta[j]);
    if (Math.max(...delta.map(Math.abs)) < EPS) return beta;
  }
  throw new Error("Payoff direction fit did not converge");
}

function fitDirectionPayoffs(samples, lags, baseline = fitPayoffs(samples, lags)) {
  const years = new Map();
  for (const { date } of samples) years.set(date.slice(0, 4), (years.get(date.slice(0, 4)) ?? 0) + 1);
  const weights = samples.map(({ date }) => 1 / (years.size * years.get(date.slice(0, 4))));
  const { center, scale } = baseline;
  const xs = samples.map(({ x }) => [1, ...x.map((value, i) => (value - center[i]) / scale[i])]);
  const components = lags.map((_, j) => {
    const values = samples.map(({ y }) => y[j]);
    const outcomes = values.map((value) => Number(value > 0));
    const wins = dot(weights, outcomes), losses = dot(weights, outcomes.map((win) => 1 - win));
    const rate = wins / (wins + losses);
    return { rate,
      gain: wins ? dot(weights, values.map((value) => Math.max(0, value))) / wins : 0,
      nonwin: losses ? dot(weights, values.map((value) => Math.min(0, value))) / losses : 0,
      beta: wins && losses ? fitProbability(xs, outcomes, weights, rate) : null };
  });
  return { center, scale, components, trainingLots: samples.length };
}

function estimateDirectionPayoffs(model, x) {
  const z = [1, ...x.map((value, i) => (value - model.center[i]) / model.scale[i])];
  return model.components.map(({ rate, beta, gain, nonwin }) => {
    const probability = beta ? sigmoid(dot(z, beta)) : rate;
    return probability * gain + (1 - probability) * nonwin;
  });
}

function probabilityOfPositivePayoff(model, x, lagIndex) {
  const { rate, beta } = model.components[lagIndex];
  const z = [1, ...x.map((value, i) => (value - model.center[i]) / model.scale[i])];
  return beta ? sigmoid(dot(z, beta)) : rate;
}

function chooseDirectionWait(model, x, margin, lags) {
  return lags[bestWaitIndex(estimateDirectionPayoffs(model, x), margin)];
}

module.exports = { fitDirectionPayoffs, estimateDirectionPayoffs, chooseDirectionWait, probabilityOfPositivePayoff };
