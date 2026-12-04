const EPS = 1e-8;

function mixedAvailabilityBound(windows, checkpoints) {
  if (!Number.isInteger(checkpoints) || checkpoints < 1 || checkpoints > 8) throw new Error("Use a bounded number of overlapping checkpoints");
  if (!windows.length) return null;
  const masks = 2 ** checkpoints, states = masks / 2;
  const byEnd = new Map();
  for (const { index, payoffs } of windows) {
    if (!Number.isSafeInteger(index) || index < 0 || index > Number.MAX_SAFE_INTEGER - checkpoints || !Array.isArray(payoffs) ||
        payoffs.length !== masks || ![...payoffs].every(Number.isFinite) || byEnd.has(index + checkpoints - 1)) {
      throw new Error("Require one fully priced alternative lot per unique checkpoint start");
    }
    byEnd.set(index + checkpoints - 1, payoffs);
  }
  const positions = [...byEnd.keys()].sort((a, b) => a - b);
  const first = positions[0] - checkpoints + 1, last = positions.at(-1);
  if (last - first > 10_000) throw new Error("Availability replay exceeds its bounded calendar");
  let low = Array(states).fill(Infinity), high = Array(states).fill(-Infinity);
  low[0] = high[0] = 0;
  for (let i = first; i <= last; i++) {
    const payable = byEnd.get(i);
    const nextLow = Array(states).fill(Infinity), nextHigh = Array(states).fill(-Infinity);
    // Keep the last k-1 choices: overlapping lots must share each date's availability.
    for (let state = 0; state < states; state++) for (let bit = 0; bit <= 1; bit++) {
      const mask = 2 * state + bit, keep = mask % states, edge = payable?.[mask] ?? 0;
      nextLow[keep] = Math.min(nextLow[keep], low[state] + edge);
      nextHigh[keep] = Math.max(nextHigh[keep], high[state] + edge);
    }
    low = nextLow;
    high = nextHigh;
  }
  const lower = Math.min(...low) / windows.length, upper = Math.max(...high) / windows.length;
  const staticMean = (mask) => windows.reduce((total, { payoffs }) => total + payoffs[mask], 0) / windows.length;
  const allLag1 = staticMean(0), allLag0 = staticMean(masks - 1);
  if (Math.min(allLag1, allLag0) + EPS < lower || Math.max(allLag1, allLag0) - EPS > upper) {
    throw new Error("Both fixed lag paths must lie inside the shared availability bound");
  }
  return { scope: "historical_binary_lag_paths_not_verified_availability_or_forecast", lots: windows.length,
    potentiallyAffectedLots: windows.filter(({ payoffs }) => payoffs.some((p) => Math.abs(p - payoffs[0]) > EPS)).length,
    allLag1, allLag0, lowerEdgePercent: lower, upperEdgePercent: upper,
    direction: lower > EPS ? "positive_for_all_paths" : upper < -EPS ? "negative_for_all_paths" :
      lower < -EPS && upper > EPS ? "sign_depends_on_availability" : "includes_tie" };
}

module.exports = { mixedAvailabilityBound };
