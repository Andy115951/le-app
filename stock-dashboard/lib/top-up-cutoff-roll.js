const EPS = 1e-8;
const sum = (values) => values.reduce((a, b) => a + b, 0);

function rollingCutoffFolds(months) {
  const lookback = 12, embargo = 1, step = 6;
  if (months.length <= lookback + embargo || months.some((month, i) =>
    typeof month !== "string" || i > 0 && month <= months[i - 1])) {
    throw new Error("Rolling cutoff selection requires an ordered, mature funding cohort");
  }
  const blocks = [];
  for (let testStart = lookback + embargo; testStart < months.length; testStart += step) {
    const trainEnd = testStart - embargo;
    blocks.push({ trainStart: trainEnd - lookback, trainEnd, testStart, testEnd: Math.min(testStart + step, months.length) });
  }
  return blocks;
}

function slicePanel(panel, start, end) {
  const months = panel.months.slice(start, end);
  const positions = months.map((_, i) => i + start);
  return { id: panel.id, months, lanes: panel.lanes.slice(start, end),
    ...(panel.reprice ? { reprice: (witness, weights, access) => panel.reprice(witness, weights, access, positions) } : {}) };
}

function rollingPanel(panel, blocks, weightsAt) {
  const segments = blocks.map((block, i) => ({ panel: slicePanel(panel, block.testStart, block.testEnd), weights: weightsAt(i) }));
  return { id: panel.id, months: segments.flatMap(({ panel }) => panel.months),
    lanes: segments.flatMap(({ panel, weights }) => panel.lanes.map((pair) => pair.map(({ weight, payoff }) => ({
      weight, payoff: { earliest: 0, rolling: sum(Object.entries(weights).map(([key, value]) => payoff[key] * value)) }
    })))),
    ...(panel.reprice ? { reprice(witness, weights) {
      let position = 0, payoff = 0, baseline = 0;
      const missed = new Set(witness.missed);
      for (const { panel: segment, weights: segmentWeights } of segments) {
        let weight = 0;
        const localMisses = [];
        for (const [i, pair] of segment.lanes.entries()) {
          const late = missed.has(position + i);
          weight += pair[Number(late)].weight;
          if (late) localMisses.push(i);
        }
        const cancelled = witness.cancelled !== null && witness.cancelled >= position &&
          witness.cancelled < position + segment.months.length ? witness.cancelled - position : null;
        payoff += weight * segment.reprice({ missed: localMisses, cancelled }, segmentWeights);
        baseline += weight;
        position += segment.months.length;
      }
      return (weights.rolling ?? 0) * payoff / baseline;
    } } : {}) };
}

function matchedCutoffMonths(panels) {
  const months = panels[0]?.months;
  if (!months) throw new Error("At least one cutoff cohort is required");
  if (panels.some((panel) => panel.months.length !== months.length || panel.months.some((m, i) => m !== months[i]))) {
    throw new Error("Each recalibration era must compare the same funded months");
  }
  return months;
}

function scoreRollingCutoffWeights(panels, blocks, weightsAt, { worstWitness, checkWitnessPrice }, includeEndpoints = false) {
  const sample = panels.map((panel) => rollingPanel(panel, blocks, weightsAt));
  const score = (cancelOne) => {
    const worst = worstWitness(sample, { rolling: 1 }, cancelOne);
    checkWitnessPrice(worst, { rolling: 1 });
    return { edgePercent: worst.edgePercent, cohort: worst.panel.id, missed: worst.missed.map((i) => worst.panel.months[i]),
      cancelled: worst.cancelled === null ? null : worst.panel.months[worst.cancelled] };
  };
  const stress = { allCutoffs: score(false), oneSharedSkip: score(true) };
  if (!includeEndpoints) return stress;
  const endpoint = (panel, offset) => {
    const lanes = panel.lanes.map((pair) => pair[offset]);
    const edgePercent = sum(lanes.map(({ payoff }) => payoff.rolling)) / sum(lanes.map(({ weight }) => weight));
    checkWitnessPrice({ panel, edgePercent, missed: offset ? lanes.map((_, i) => i) : [], cancelled: null }, { rolling: 1 });
    return edgePercent;
  };
  return { ...stress, endpoints: sample.map((panel) => ({ cohort: panel.id,
    sameCutoffPercent: endpoint(panel, 0), nextCutoffPercent: endpoint(panel, 1) })) };
}

function auditRollingCutoffWeights(panels, keys, { solve, worstWitness, checkWitnessPrice }) {
  const months = matchedCutoffMonths(panels);
  const blocks = rollingCutoffFolds(months);
  const fits = blocks.map(({ trainStart, trainEnd }) =>
    solve(panels.map((panel) => slicePanel(panel, trainStart, trainEnd)), keys, true));
  const summarize = (weightsAt) =>
    scoreRollingCutoffWeights(panels, blocks, weightsAt, { worstWitness, checkWitnessPrice });
  return { testMonths: months.slice(blocks[0].testStart), folds: blocks.map(({ trainStart, trainEnd, testStart, testEnd }, i) => ({
    trainedMonths: months.slice(trainStart, trainEnd), excludedMonth: months[trainEnd],
    scoredMonths: months.slice(testStart, testEnd), trainingLower: fits[i].achievedPercent,
    trainingUpper: fits[i].upperPercent, weights: fits[i].weights
  })), frozenFirst: summarize(() => fits[0].weights), rolling: summarize((i) => fits[i].weights) };
}

module.exports = { auditRollingCutoffWeights, rollingCutoffFolds, matchedCutoffMonths, scoreRollingCutoffWeights };
