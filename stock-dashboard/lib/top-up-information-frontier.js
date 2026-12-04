const EPS = 1e-8;
const GOALS_BPS = [0, 10, 25, 50];
const DETECTION_SHARES = [0.25, 0.5, 0.75, 1];
function prefix(values) {
  const sums = [0];
  for (const value of values) sums.push(sums.at(-1) + value);
  return sums;
}

function informationFrontier(matrix, lag) {
  const { lots, score } = matrix;
  if (!lots.length || !Number.isSafeInteger(lag) || lag <= 0 || lots.some(({ values }) =>
    ![values[0], values[lag]].every((value) => Number.isFinite(value) && value > 0))) {
    throw new Error("Need paired, positive earliest and delayed values at a common mark");
  }
  const baseline = lots.reduce((total, { values }) => total + values[0], 0);
  const changes = lots.map(({ values }, i) => ({ i, bps: (values[lag] - values[0]) / baseline * 10000 }));
  const gains = changes.filter(({ bps }) => bps > EPS).sort((a, b) => a.bps - b.bps);
  const losses = changes.filter(({ bps }) => bps < -EPS).sort((a, b) => b.bps - a.bps);
  const value = ({ bps }) => bps;
  const largestGains = gains.toReversed(), largestLosses = losses.toReversed();
  const smallGain = prefix(gains.map(value)), largeGain = prefix(largestGains.map(value));
  const smallLoss = prefix(losses.map(value)), largeLoss = prefix(largestLosses.map(value));
  const attainable = (gain, costs, target) => {
    const max = costs.findLastIndex((loss) => gain + loss + EPS >= target);
    return max >= 0 ? max : null;
  };
  const scorePicked = (picked) => {
    const active = new Set(picked.map(({ i }) => i));
    return score(lots.map((_, i) => active.has(i) ? lag : 0)).edgeVsEarliestPercent * 100;
  };
  const recallCounts = [...new Set(DETECTION_SHARES.map((share) => Math.ceil(share * gains.length)))];
  const coverage = recallCounts.map((hits) => {
    const falseWaits = Math.ceil(losses.length * 0.25);
    // With fixed hit and false-wait counts the exact extrema are sorted, independent sums.
    const worst = smallGain[hits] + largeLoss[falseWaits], best = largeGain[hits] + smallLoss[falseWaits];
    const checkedWorst = scorePicked([...gains.slice(0, hits), ...largestLosses.slice(0, falseWaits)]);
    const checkedBest = scorePicked([...largestGains.slice(0, hits), ...losses.slice(0, falseWaits)]);
    if (Math.abs(worst - checkedWorst) > EPS || Math.abs(best - checkedBest) > EPS) {
      throw new Error("Information bounds must reconcile to the full shared queue");
    }
    return { hits, falseWaitsForIllustration: falseWaits, edgeAtIllustrativeFalseWaitsBps: [worst, best],
      falseWaitsAllowed: Object.fromEntries(GOALS_BPS.map((target) => [target, {
        underWorstPayoffAssignment: attainable(smallGain[hits], largeLoss, target),
        underBestPayoffAssignment: attainable(largeGain[hits], smallLoss, target)
      }])) };
  });
  return { lag, beneficial: gains.length, harmful: losses.length, tied: lots.length - gains.length - losses.length,
    perfectEdgeBps: scorePicked(gains), coverage };
}

module.exports = { informationFrontier };
