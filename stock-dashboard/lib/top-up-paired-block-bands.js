const DRAWS = 12000, LEVEL = 0.95, EPS = 1e-10;
const average = (xs) => xs.reduce((sum, value) => sum + value, 0) / xs.length;
const quantile = (xs, p) => xs.sort((a, b) => a - b)[Math.ceil(p * xs.length) - 1];

function randomFrom(seed) {
  let state = seed;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
}

function pairedBlockBands(rows, blockSize, keys) {
  const n = rows.length;
  if (!keys.length || new Set(keys).size !== keys.length || !Number.isInteger(blockSize) || blockSize < 1 || blockSize >= n ||
      rows.some((row) => keys.some((key) => !Number.isFinite(row[key])))) throw new Error("Use complete paired blocks and unique policy keys");
  const random = randomFrom(0x35261eab);
  const columns = (fn) => Object.fromEntries(keys.map((key, i) => [key, fn(key, i)]));
  const means = columns((key) => average(rows.map((row) => row[key])));
  const centered = rows.map((row) => keys.map((key) => row[key] - means[key]));
  const errors = [];
  for (let draw = 0; draw < DRAWS; draw++) {
    const sums = Array(keys.length).fill(0);
    for (let used = 0; used < n;) {
      const start = Math.floor(random() * n);
      for (let j = 0; j < blockSize && used < n; j++, used++) {
        // Keep the entire policy vector together on each drawn date.
        const vector = centered[(start + j) % n];
        for (let k = 0; k < sums.length; k++) sums[k] += vector[k];
      }
    }
    errors.push(sums.map((value) => value / n));
  }
  const scales = keys.map((_, k) => Math.sqrt(average(errors.map((row) => row[k] ** 2))));
  const maxScores = errors.map((row) => Math.max(...row.map((value, k) => scales[k] > EPS ? Math.abs(value) / scales[k] : 0)));
  const critical = quantile(maxScores, LEVEL);
  return { draws: DRAWS, level: LEVEL, simultaneousCriticalValue: critical,
    policies: columns((key, k) => {
      const estimate = means[key], scale = scales[k];
      if (scale <= EPS) return { meanEdgePercent: estimate, pointwiseBandPercent: null, simultaneousBandPercent: null };
      const halfSingle = quantile(errors.map((row) => Math.abs(row[k])), LEVEL);
      const halfJoint = Math.max(halfSingle, scale * critical);
      return { meanEdgePercent: estimate, pointwiseBandPercent: [estimate - halfSingle, estimate + halfSingle],
        simultaneousBandPercent: [estimate - halfJoint, estimate + halfJoint] };
    }) };
}

module.exports = { pairedBlockBands };
