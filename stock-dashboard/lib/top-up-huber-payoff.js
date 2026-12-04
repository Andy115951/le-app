const { fitPayoffs, solveRidge } = require("./top-up-entry-payoff");

const RIDGE = 1, DELTA_SCALE = 1.345 * 1.4826, DELTA_MIN = 0.01, ITERATIONS = 80, TOLERANCE = 1e-9;
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);

function weightedMedian(values, weights) {
  const ordered = values.map((value, i) => ({ value, weight: weights[i] })).sort((a, b) => a.value - b.value);
  const half = weights.reduce((sum, weight) => sum + weight, 0) / 2;
  let cumulative = 0;
  for (const { value, weight } of ordered) {
    cumulative += weight;
    if (cumulative >= half) return value;
  }
  throw new Error("A robust scale needs positive total training weight");
}

function fitColumn(xs, ys, weights, initial) {
  const residuals = xs.map((x, i) => ys[i] - dot(x, initial));
  const center = weightedMedian(residuals, weights);
  const delta = Math.max(DELTA_MIN, DELTA_SCALE * weightedMedian(residuals.map((r) => Math.abs(r - center)), weights));
  let beta = initial;
  for (let iteration = 0; iteration < ITERATIONS; iteration++) {
    const matrix = beta.map(() => Array(beta.length).fill(0));
    const target = Array(beta.length).fill(0);
    // Keep the original year weights. Robust weights affect only large residuals, not the ridge penalty.
    xs.forEach((x, i) => {
      const error = Math.abs(ys[i] - dot(x, beta));
      const weight = weights[i] * (error > delta ? delta / error : 1);
      for (let j = 0; j < beta.length; j++) {
        target[j] += weight * x[j] * ys[i];
        for (let k = 0; k < beta.length; k++) matrix[j][k] += weight * x[j] * x[k];
      }
    });
    for (let j = 1; j < beta.length; j++) matrix[j][j] += RIDGE;
    const next = solveRidge(matrix, target);
    if (Math.max(...next.map((value, i) => Math.abs(value - beta[i]))) <= TOLERANCE) {
      return { beta: next, delta, iterations: iteration + 1,
        reducedWeightSamples: xs.filter((x, i) => Math.abs(ys[i] - dot(x, next)) > delta).length };
    }
    beta = next;
  }
  throw new Error("Huber payoff fit did not converge on the historical training rows");
}

function fitHuberPayoffs(samples, lags) {
  const baseline = fitPayoffs(samples, lags);
  const counts = new Map();
  for (const { date } of samples) {
    const year = date.slice(0, 4);
    counts.set(year, (counts.get(year) ?? 0) + 1);
  }
  const weights = samples.map(({ date }) => 1 / (counts.size * counts.get(date.slice(0, 4))));
  const xs = samples.map(({ x }) => [1, ...x.map((value, j) => (value - baseline.center[j]) / baseline.scale[j])]);
  const fit = lags.map((_, i) => fitColumn(xs, samples.map(({ y }) => y[i]), weights,
    [baseline.intercepts[i], ...baseline.coefficients[i]]));
  return { ...baseline, intercepts: fit.map(({ beta }) => beta[0]), coefficients: fit.map(({ beta }) => beta.slice(1)),
    huber: fit.map(({ beta, ...detail }, i) => ({ lag: lags[i], ...detail })) };
}

module.exports = { fitHuberPayoffs };
