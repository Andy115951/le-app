const WIDTHS = [1, 2];
const SUPPORT = { minAffinity: 0.01, minEffectiveYears: 2.5, minEffectiveBlocks: 8 };

function fitSimilarPayoffs(samples, { center, scale }, width) {
  if (!WIDTHS.includes(width) || !samples.length || !center.length || center.length !== scale.length ||
      !center.every(Number.isFinite) || !scale.every((value) => Number.isFinite(value) && value > 0)) {
    throw new Error("Use a fixed bandwidth and a training-only feature scale");
  }
  const yearCounts = new Map(), yearIds = new Map(), blockIds = new Map();
  const responses = samples[0].y.length;
  const standardize = (x) => x.map((value, j) => (value - center[j]) / scale[j]);
  const observations = samples.map(({ date, i, x, y }) => {
    if (x.length !== center.length || !x.every(Number.isFinite) || !Number.isSafeInteger(i) || i < 0 ||
        y.length !== responses || !responses || !y.every(Number.isFinite)) {
      throw new Error("Use complete historical feature vectors and payoffs");
    }
    const year = date.slice(0, 4);
    const block = year + ":" + Math.floor(i / 23);
    if (!yearIds.has(year)) yearIds.set(year, yearIds.size);
    if (!blockIds.has(block)) blockIds.set(block, blockIds.size);
    yearCounts.set(year, (yearCounts.get(year) ?? 0) + 1);
    return { x: standardize(x), y, year, yearId: yearIds.get(year), blockId: blockIds.get(block) };
  });
  for (const row of observations) row.prior = 1 / (yearCounts.size * yearCounts.get(row.year));
  const inverse = 1 / (2 * width ** 2);
  const effective = (total, weights) => total ? total ** 2 / weights.reduce((sum, w) => sum + w ** 2, 0) : 0;
  return (x) => {
    if (x.length !== center.length || !x.every(Number.isFinite)) throw new Error("Invalid query features");
    const query = standardize(x);
    let affinity = 0;
    const yearWeights = new Float64Array(yearIds.size), blockWeights = new Float64Array(blockIds.size);
    const sums = Array(responses).fill(0);
    for (const row of observations) {
      let distance = 0;
      for (let j = 0; j < query.length; j++) distance += (query[j] - row.x[j]) ** 2;
      const weight = row.prior * Math.exp(-distance * inverse);
      affinity += weight;
      yearWeights[row.yearId] += weight;
      blockWeights[row.blockId] += weight;
      for (let j = 0; j < responses; j++) sums[j] += weight * row.y[j];
    }
    const effectiveYears = effective(affinity, yearWeights), effectiveBlocks = effective(affinity, blockWeights);
    // Neighboring 23-day groups can still share payoff dates. These are concentration checks, not uncertainty estimates.
    const supported = affinity >= SUPPORT.minAffinity && effectiveYears >= SUPPORT.minEffectiveYears &&
      effectiveBlocks >= SUPPORT.minEffectiveBlocks;
    return { predictions: supported ? sums.map((value) => value / affinity) : null, affinity, effectiveYears, effectiveBlocks };
  };
}

module.exports = { fitSimilarPayoffs, WIDTHS, SUPPORT };
