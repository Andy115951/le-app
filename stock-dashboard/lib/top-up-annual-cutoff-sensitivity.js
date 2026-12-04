const EPS = 1e-8, MAX_SPLITS = 16;
const PROBABILITIES = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1];

function splitCoefficients(coefficients) {
  const left = [coefficients[0]], right = [coefficients.at(-1)];
  let row = coefficients;
  while (row.length > 1) {
    row = row.slice(1).map((b, i) => (row[i] + b) / 2);
    left.push(row[0]);
    right.push(row.at(-1));
  }
  return [left, right.reverse()];
}

function valueAt(coefficients, probability) {
  let row = coefficients;
  while (row.length > 1) row = row.slice(1).map((b, i) => (1 - probability) * row[i] + probability * b);
  return row[0];
}

function certifyJointWin(numerators, denominator) {
  const margins = numerators.map((row) => row.map((value, i) => value - EPS * denominator[i]));
  const intervals = [];
  const push = (from, through, status) => {
    if (intervals.at(-1)?.status === status) intervals.at(-1).through = through;
    else intervals.push({ from, through, status });
  };
  function walk(rows, from, through, depth) {
    // A Bernstein polynomial stays inside the range of its coefficients on this interval.
    if (rows.every((row) => row.every((value) => value > 0))) return push(from, through, "beats_both");
    if (rows.some((row) => row.every((value) => value <= 0))) return push(from, through, "does_not_beat_both");
    if (depth === MAX_SPLITS) return push(from, through, "boundary_unresolved");
    const split = rows.map(splitCoefficients), mid = (from + through) / 2;
    walk(split.map(([left]) => left), from, mid, depth + 1);
    walk(split.map(([, right]) => right), mid, through, depth + 1);
  }
  walk(margins, 0, 1, 0);
  return intervals;
}

function auditAnnualCutoffSensitivity(lanes, profiles, months) {
  const count = 2 ** months;
  if (!Number.isInteger(months) || months < 1 || months > 12 || lanes.length !== count ||
      new Set(lanes.map(({ mask }) => mask)).size !== count ||
      lanes.some(({ mask, fundValue }) => !Number.isInteger(mask) || mask < 0 || mask >= count || !Number.isFinite(fundValue) || fundValue < 0) ||
      !profiles.blind || Object.values(profiles).some((rows) => rows.length !== count)) {
    throw new Error("Need the same complete initial-cutoff paths and the first-eligible control");
  }
  const feasible = (row) => Number.isFinite(row.edge) && row.shape.compatible;
  return { scope: "historical_cutoff_scenarios_not_estimated_miss_probabilities", paths: count,
    pairedRules: Object.fromEntries(Object.entries(profiles).filter(([name]) => name !== "blind").map(([name, profile]) => {
      const groups = Array.from({ length: months + 1 }, () => ({ count: 0, fund: 0, earliest: 0, blind: 0 }));
      const pathDifferences = [];
      for (const [i, { mask, fundValue }] of lanes.entries()) {
        const chosen = profile[i], blind = profiles.blind[i];
        if (!feasible(chosen) || !feasible(blind) || !(fundValue > 0)) continue;
        const diffs = [chosen.edge, chosen.edge - blind.edge];
        pathDifferences.push(diffs);
        const group = groups[mask.toString(2).replace(/0/g, "").length];
        group.count++;
        group.fund += fundValue;
        group.earliest += fundValue * diffs[0];
        group.blind += fundValue * diffs[1];
      }
      if (pathDifferences.length !== count) return [name, { pairedPaths: pathDifferences.length, complete: false }];
      const denominator = groups.map(({ fund, count }) => fund / count);
      const [toEarliest, toBlind] = ["earliest", "blind"].map((key) => groups.map((row) => row[key] / row.count));
      const range = (i) => {
        const points = pathDifferences.map((row) => row[i]);
        return [Math.min(...points), Math.max(...points)];
      };
      const wins = pathDifferences.filter(([earliest, blind]) => earliest > EPS && blind > EPS).length;
      return [name, { pairedPaths: count, complete: true, jointWinningPaths: wins, jointlyWinsEveryPath: wins === count,
        arbitraryCutoffMixRange: { vsEarliestPoints: range(0), vsFirstEligiblePoints: range(1) },
        independentSameProbabilityIntervals: certifyJointWin([toEarliest, toBlind], denominator),
        independentSensitivity: PROBABILITIES.map((probability) => {
          const total = valueAt(denominator, probability);
          return { probability, vsEarliestPoints: valueAt(toEarliest, probability) / total,
            vsFirstEligiblePoints: valueAt(toBlind, probability) / total };
        }) }];
    })) };
}

module.exports = { auditAnnualCutoffSensitivity };
