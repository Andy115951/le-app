const { matchedCutoffMonths, rollingCutoffFolds, scoreRollingCutoffWeights } = require("./top-up-cutoff-roll");

const BASELINE = "earliest";
const CLIP_PP = 0.5;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

function normalizedWeights(logs) {
  const offset = Math.max(...logs.values());
  const masses = [...logs].map(([key, log]) => [key, Math.exp(log - offset)]);
  const total = sum(masses.map(([, mass]) => mass));
  return Object.fromEntries(masses.map(([key, mass]) => [key, mass / total]));
}

function fitOnlineCutoffWeights(panels, keys) {
  const months = matchedCutoffMonths(panels);
  const [first] = rollingCutoffFolds(months);
  const candidates = keys.filter((key) => key !== BASELINE);
  if (candidates.length === 0 || !keys.includes(BASELINE) || new Set(keys).size !== keys.length) {
    throw new Error("Online cutoffs need distinct candidates and the earliest baseline");
  }
  const relative = (i, key) => panels.flatMap((panel) => panel.lanes[i].map(({ weight, payoff }) => {
    const edge = (payoff[key] - payoff[BASELINE]) / weight;
    if (!(weight > 0) || !Number.isFinite(edge)) throw new Error("Invalid online cutoff payoff");
    return edge;
  }));
  const groups = new Map();
  for (const key of candidates) {
    const signature = JSON.stringify(months.slice(0, first.trainEnd).flatMap((_, i) => relative(i, key)));
    if (!groups.has(signature)) groups.set(signature, []);
    groups.get(signature).push(key);
  }
  const prior = Object.fromEntries([[BASELINE, 0.5], ...[...groups.values()].flatMap((aliases) =>
    aliases.map((key) => [key, 0.5 / groups.size / aliases.length]))]);
  const meanLogs = new Map(keys.map((key) => [key, Math.log(prior[key])]));
  const worstLogs = new Map(meanLogs);
  const score = (edge) => Math.max(-1, Math.min(1, edge / CLIP_PP));
  let next = 0;
  const steps = months.slice(first.testStart).map((month, j) => {
    const testIndex = first.testStart + j;
    // Do not learn from the immediately preceding nominal funding month.
    while (next < testIndex - 1) {
      for (const key of keys) {
        const edges = relative(next, key);
        meanLogs.set(key, meanLogs.get(key) + score(sum(edges) / edges.length));
        worstLogs.set(key, worstLogs.get(key) + score(Math.min(...edges)));
      }
      next++;
    }
    return { month, trainedThrough: months[next - 1], mean: normalizedWeights(meanLogs), worst: normalizedWeights(worstLogs) };
  });
  return { warmupMonths: months.slice(0, first.trainEnd), testStart: first.testStart,
    groups: groups.size, rewardClipPp: CLIP_PP, prior, steps };
}

function auditOnlineCutoffWeights(panels, keys, helpers) {
  const fit = fitOnlineCutoffWeights(panels, keys);
  const blocks = fit.steps.map((_, i) => ({ testStart: fit.testStart + i, testEnd: fit.testStart + i + 1 }));
  const evaluate = (weightsAt) => {
    const baselineWeights = fit.steps.map((_, i) => weightsAt(i)[BASELINE]);
    return { ...scoreRollingCutoffWeights(panels, blocks, weightsAt, helpers, true),
      meanEarliestWeight: sum(baselineWeights) / baselineWeights.length, lastEarliestWeight: baselineWeights.at(-1) };
  };
  return { warmupMonths: fit.warmupMonths, groups: fit.groups, rewardClipPp: fit.rewardClipPp, prior: fit.prior,
    frozenPrior: evaluate(() => fit.prior), onlineMean: evaluate((i) => fit.steps[i].mean),
    onlineWorst: evaluate((i) => fit.steps[i].worst), steps: fit.steps };
}

module.exports = { auditOnlineCutoffWeights, fitOnlineCutoffWeights };
