const { fillTrace } = require("./top-up-burst-study");
const { costExposure, netEdge } = require("./top-up-joint-friction");

const MAX_LATE = [1, 2], PREMIUM_BPS = 10, MISS = 0.25, EPS = 1e-8;

function priceReleaseSlips(plan, lot, protocol, lags) {
  const principal = lags.length * lot;
  const earliest = fillTrace(plan, lot, protocol);
  const planned = fillTrace(plan, lot, protocol, lags);
  const baseline = earliest.markedFundCents;
  const edge = (fill) => {
    if (earliest.invested !== principal || fill.invested !== principal) return null;
    const costs = costExposure([plan.flatMap(({ date, nav }, i) => earliest.amounts[i] || fill.amounts[i] ?
      [{ date, nav, earliestCents: earliest.amounts[i], candidateCents: fill.amounts[i] }] : [])]);
    return netEdge(100 * (fill.markedFundCents / baseline - 1), costs.movedUnits / costs.earliestUnits, 0, PREMIUM_BPS, 0);
  };
  const onSchedule = edge(planned);
  const variants = MAX_LATE.map((extra) => lags.flatMap((lag, receipt) => {
    if (!lag) return [];
    // A missed release only holds that tail back; already-ready cash still uses its normal quota.
    const fill = fillTrace(plan, lot, protocol, lags.map((value, i) => value + (i === receipt ? extra : 0)));
    return [{ receipt, extra, edgePercent: edge(fill), changed: fill.amounts.some((value, i) => value !== planned.amounts[i]) }];
  }));
  const byMaxExtraDays = Object.fromEntries(MAX_LATE.map((max, i) => {
    const checked = variants.slice(0, i + 1).flat();
    const comparable = onSchedule !== null && checked.every(({ edgePercent }) => edgePercent !== null);
    const worst = comparable ? checked.reduce((current, candidate) =>
      candidate.edgePercent < current.edgePercent - EPS ? candidate : current, { edgePercent: onSchedule }) : null;
    return [max, { alternatives: checked.length, unpriced: checked.filter(({ edgePercent }) => edgePercent === null).length,
      changedFills: checked.filter(({ changed }) => changed).length, worst }];
  }));
  return { baseline, onSchedule, byMaxExtraDays };
}

function summarizeReleaseSlips(paths, months) {
  const seen = new Set(paths.map(({ mask }) => mask));
  if (!months.length || months.length > 12 || paths.length !== 2 ** months.length || seen.size !== paths.length ||
      paths.some(({ mask }) => !Number.isInteger(mask) || mask < 0 || mask >= paths.length)) {
    throw new Error("Release-slip audit requires complete initial cutoff enumeration");
  }
  const weights = paths.map(({ mask }) => {
    const missed = months.filter((_, i) => (mask >> i) & 1).length;
    return MISS ** missed * (1 - MISS) ** (months.length - missed);
  });
  const expected = (values) => {
    if (!values.every(Number.isFinite) || paths.some(({ baseline }) => !(baseline > 0))) return null;
    const scales = weights.map((w, i) => w * paths[i].baseline);
    return values.reduce((total, value, i) => total + value * scales[i], 0) / scales.reduce((a, b) => a + b);
  };
  return { paths: paths.length, premiumBps: PREMIUM_BPS, hypotheticalIndependentInitialMissProbability: MISS,
    onScheduleExpectedEdgePercent: expected(paths.map(({ onSchedule }) => onSchedule)),
    byMaxExtraDays: Object.fromEntries(MAX_LATE.map((max) => {
      const outcomes = paths.map(({ byMaxExtraDays }) => byMaxExtraDays[max]);
      const coverage = outcomes.filter(({ worst }) => worst !== null).length;
      const worst = outcomes.reduce((current, { worst }, i) =>
        worst && (!current || worst.edgePercent < current.edgePercent) ?
          { ...worst, missedFirstCutoff: months.filter((_, j) => (paths[i].mask >> j) & 1) } : current, null);
      const sum = (key) => outcomes.reduce((total, row) => total + row[key], 0);
      return [max, { fullCoveragePaths: coverage, alternatives: sum("alternatives"), unpricedAlternatives: sum("unpriced"),
        changedFillAlternatives: sum("changedFills"),
        negativeCoveredPaths: outcomes.filter(({ worst }) => worst && worst.edgePercent < -EPS).length,
        worstExpectedEdgePercent: expected(outcomes.map(({ worst }) => worst?.edgePercent ?? null)),
        worstCoveredPath: worst ? { edgePercent: worst.edgePercent, missedFirstCutoff: worst.missedFirstCutoff,
          lateRelease: worst.extra ? { receiptMonth: months[worst.receipt], extraDealingDays: worst.extra } : null } : null }];
    })) };
}

module.exports = { priceReleaseSlips, summarizeReleaseSlips };
