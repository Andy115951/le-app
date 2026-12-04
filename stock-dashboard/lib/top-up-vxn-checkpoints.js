const VXN_POLICIES = ["highOnlyLag1", "vetoHighLag1", "highOnlyLag0", "vetoHighLag0"];
const MIXED_POLICIES = ["highOnly", "vetoHigh"];
const HIGH_PERCENTILE = 90;
const ROTATIONS = [1, 3, 5, 10];
const mean = (xs) => xs.length ? xs.reduce((sum, value) => sum + value, 0) / xs.length : null;

function validateCheckpoints(path, parents, ranks) {
  if (path.length !== parents.length || ranks.length !== path.length || ranks.some((pair) => !Array.isArray(pair) || pair.length !== 2)) {
    throw new Error("Need a direction and two dated VXN lag annotations per checkpoint");
  }
}

function checkpointLag(path, parents, ranks, modeAt, onlyHigh) {
  const release = path.findIndex((state, i) => {
    const rank = ranks[i][modeAt(i)];
    return !parents[i][state].wait || (Number.isFinite(rank) && (rank >= HIGH_PERCENTILE) !== onlyHigh);
  });
  return release === -1 ? path.length : release;
}

function vxnCheckpointLags(path, parents, ranks) {
  validateCheckpoints(path, parents, ranks);
  const lag = (mode, onlyHigh) => checkpointLag(path, parents, ranks, () => mode, onlyHigh);
  return { highOnlyLag1: lag(0, true), vetoHighLag1: lag(0, false), highOnlyLag0: lag(1, true), vetoHighLag0: lag(1, false) };
}

function vxnLagPayoffs(path, parents, ranks, releaseEdges) {
  validateCheckpoints(path, parents, ranks);
  return Object.fromEntries(MIXED_POLICIES.map((key) => [key, Array.from({ length: 2 ** path.length }, (_, mask) => {
    const oldestBit = (i) => (mask >> (path.length - 1 - i)) & 1;
    return releaseEdges[checkpointLag(path, parents, ranks, oldestBit, key === "highOnly")];
  })]));
}

function vxnCalendarControls(rows, byMonth, policy) {
  const observed = mean(rows.map(({ edges }) => edges[policy]));
  const controls = ROTATIONS.map((offset) => {
    let changed = 0;
    const edges = [...byMonth.values()].flatMap((month) => month.map((row, i) => {
      const donor = month[(i + offset) % month.length].decisions[policy];
      if (donor !== row.decisions[policy]) changed++;
      return row.releaseEdges[donor];
    }));
    return { offset, changed, meanEdgePercent: mean(edges) };
  });
  return { scope: "within_month_hindsight_calendar_rotations_same_lag_counts", observed, controls,
    beatsAllChangedControls: observed !== null && controls.some(({ changed }) => changed) &&
      controls.every(({ changed, meanEdgePercent }) => !changed || observed > meanEdgePercent + 1e-8) };
}

module.exports = { VXN_POLICIES, MIXED_POLICIES, vxnCheckpointLags, vxnCalendarControls, vxnLagPayoffs };
