const DEADLINE = 5, EPS = 1e-8;
const RELEASES = ["fixedOne", "dipOnePercent", "eitherOnePercent"];

function tailReleaseLags(plan, start, closeAt) {
  if (!plan[start + DEADLINE]) throw new Error("A selected receipt must have its whole release window");
  const known = (row) => {
    const quote = closeAt(row);
    if (!quote || !(quote.date < row.date) || !(Number.isFinite(quote.adjustedClose) && quote.adjustedClose > 0)) {
      throw new Error("Tail release uses only strictly earlier known Nasdaq closes");
    }
    return quote;
  };
  const anchor = known(plan[start]);
  const lags = { fixedOne: 1, dipOnePercent: DEADLINE, eitherOnePercent: DEADLINE };
  let previous = anchor.date;
  for (let i = 1; i < DEADLINE && (lags.dipOnePercent === DEADLINE || lags.eitherOnePercent === DEADLINE); i++) {
    const close = known(plan[start + i]);
    if (close.date < previous) throw new Error("Known closes cannot go backward during the wait");
    if (close.date === previous) continue;
    previous = close.date;
    const change = 100 * (close.adjustedClose / anchor.adjustedClose - 1);
    if (change <= -1 + EPS && lags.dipOnePercent === DEADLINE) lags.dipOnePercent = i;
    if (Math.abs(change) >= 1 - EPS && lags.eitherOnePercent === DEADLINE) lags.eitherOnePercent = i;
  }
  return lags;
}

function compareTailRelease(rows, count) {
  return Object.fromEntries(RELEASES.map((key) => {
    const lane = rows.map((row) => ({ fixed: row, challenger: row.releases[key] }));
    const matched = lane.filter(({ fixed, challenger }) => Number.isFinite(fixed.edge) && Number.isFinite(challenger.edge) &&
      fixed.shape.compatible && challenger.shape.compatible);
    const eligible = matched.length === count;
    const w = matched.reduce((total, { fixed }) => total + fixed.weight, 0);
    const sum = (field) => eligible ? matched.reduce((total, row) => total + row.fixed.weight * field(row), 0) / w : null;
    const delta = ({ fixed, challenger }) => challenger.edge - fixed.edge;
    return [key, { matchedBudgetPaths: matched.length,
      releaseBeforeFifthPaths: lane.filter(({ challenger }) => challenger.lag > 0 && challenger.lag < DEADLINE).length,
      improvesFixedFivePaths: matched.filter((row) => delta(row) > EPS).length,
      worsensFixedFivePaths: matched.filter((row) => delta(row) < -EPS).length,
      negativeVsEarliestPaths: matched.filter(({ challenger }) => challenger.edge < -EPS).length,
      weightedEdgeVsEarliestPercent: sum(({ challenger }) => challenger.edge),
      weightedImprovementVsFixedFivePoints: sum(delta) }];
  }));
}

module.exports = { tailReleaseLags, compareTailRelease };
