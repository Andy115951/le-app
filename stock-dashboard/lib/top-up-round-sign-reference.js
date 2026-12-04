const EPS = 1e-10;
const MAX_ROUNDS = 16;

function rowsOf(vectors) {
  const rows = Object.entries(vectors);
  const count = rows[0]?.[1]?.length ?? 0;
  if (!count || count > MAX_ROUNDS || rows.some(([, values]) => !Array.isArray(values) ||
      values.length !== count || Array.from(values).some((value) => !Number.isFinite(value)))) return null;
  return { rows, count, patterns: 2 ** count };
}

function signedMean(values, flips) {
  return values.reduce((sum, value, i) => sum + (flips & (1 << i) ? -value : value), 0) / values.length;
}

function selectionSignReference(vectors) {
  const input = rowsOf(vectors);
  if (!input) return null;
  const { rows, patterns } = input;
  const scores = rows.map(([name, values]) => ({ name, values, mean: signedMean(values, 0) }));
  const winner = scores.reduce((a, b) => b.mean > a.mean + EPS ? b : a);
  let familyTail = 0, winnerOnlyTail = 0;
  for (let mask = 0; mask < patterns; mask++) {
    // One sign per market round, shared by every rule, with selection repeated inside each pattern.
    if (scores.some(({ values }) => signedMean(values, mask) >= winner.mean - EPS)) familyTail++;
    if (signedMean(winner.values, mask) >= winner.mean - EPS) winnerOnlyTail++;
  }
  return { candidates: rows.length, selectedRule: winner.name, observedEdgePercent: winner.mean,
    patterns, familyTail, winnerOnlyTail };
}

function frozenSignReference(vectors) {
  const input = rowsOf(vectors);
  if (!input) return null;
  const { rows, patterns } = input;
  const observedByValuation = Object.fromEntries(rows.map(([name, values]) => [name, signedMean(values, 0)]));
  const observedEdgePercent = Math.min(...Object.values(observedByValuation));
  let tail = 0;
  for (let mask = 0; mask < patterns; mask++) {
    if (rows.every(([, values]) => signedMean(values, mask) >= observedEdgePercent - EPS)) tail++;
  }
  return { observedEdgePercent, observedByValuation, patterns, tail, minimumTailFraction: 1 / patterns };
}

module.exports = { selectionSignReference, frozenSignReference };
