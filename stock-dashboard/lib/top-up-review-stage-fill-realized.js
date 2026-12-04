const { scorePolicy } = require("./top-up-review-stage-fill-signal");
const { VXN_MENU, summarizeGatedContrast } = require("./top-up-review-stage-fill-vxn");

const RETURN_DAYS = 22, RANK_DAYS = 504, LAGS = [1, 0];
const PARENTS = VXN_MENU.filter(({ vxnGate, percent }) => !vxnGate && percent > 0);
const IMP = VXN_MENU.filter(({ vxnGate }) => vxnGate === "high");
const realizedId = (id) => `${id}:realized`;
const RV_MENU = [...VXN_MENU.filter(({ vxnGate }) => !vxnGate), ...IMP,
  ...IMP.map((entry) => ({ ...entry, id: realizedId(entry.id), rankSource: "realized" }))];

function realizedRankAnnotator(market) {
  const squares = market.map(({ adjustedClose }, i) => i ? Math.log(adjustedClose / market[i - 1].adjustedClose) ** 2 : 0);
  if (market.some(({ date, adjustedClose }, i) => !(adjustedClose > 0) || !Number.isFinite(squares[i]) ||
      (i && market[i - 1].date >= date))) throw new Error("Need chronological valid Nasdaq closing prices");
  const variance = squares.map((_, i) => i < RETURN_DAYS ? null :
    squares.slice(i - RETURN_DAYS + 1, i + 1).reduce((a, b) => a + b, 0) / RETURN_DAYS);
  const ranks = variance.map((value, i) => {
    if (i < RETURN_DAYS + RANK_DAYS) return null;
    let lower = 0;
    for (let prev = i - RANK_DAYS; prev < i; prev++) if (variance[prev] < value) lower++;
    return lower / RANK_DAYS * 100;
  });
  const dateIndex = new Map(market.map(({ date }, i) => [date, i]));
  return (rows) => rows.map((row) => {
    const prior = dateIndex.get(row.priorCloseDate);
    if (prior === undefined || row.priorCloseDate >= row.date || market[prior + 1]?.date < row.date) {
      throw new Error("Realized rank requires the latest strictly prior Nasdaq date");
    }
    return { ...row, realizedRanks: Object.fromEntries(LAGS.map((lag) => [lag, ranks[prior - lag] ?? null])) };
  });
}

function auditRealizedFill(training, holdouts) {
  const choices = (rows, pairedVxn) => {
    const priced = rows.filter(({ fillSignalPaths }) => fillSignalPaths?.length && fillSignalPaths.every(Boolean));
    const matched = priced.filter(({ fillSignalPaths }) => fillSignalPaths.every((path) =>
      IMP.every(({ id }) => !path[realizedId(id)].missingRealizedDays && (!pairedVxn || !path[id].missingVxnDays))));
    return { matchedRounds: matched.length, unavailableRounds: priced.length - matched.length,
      unsettledBaselineRounds: rows.length - priced.length,
      policies: Object.fromEntries(PARENTS.map(({ id }) => [id, {
        ungated: scorePolicy(matched, id),
        byLag: Object.fromEntries(LAGS.map((lag) => {
          const implied = `${id}:high:${lag}`, realized = realizedId(implied);
          return [lag, { realized: scorePolicy(matched, realized),
            ...(pairedVxn ? { implied: scorePolicy(matched, implied),
              weakestRealizedVsImplied: summarizeGatedContrast(matched, realized, implied) } : {}) }];
        }))
      }])) };
  };
  const panel = (rows) => ({ realizedCoverage: choices(rows, false), sameCoverageAsVxn: choices(rows, true) });
  return { scope: "prior_realized_volatility_vs_vxn_fixed_queue_gates_not_prospective",
    returnDays: RETURN_DAYS, rankDays: RANK_DAYS, earlier: panel(training),
    later: Object.fromEntries(Object.entries(holdouts).map(([name, rows]) => [name, panel(rows)])) };
}

module.exports = { realizedRankAnnotator, auditRealizedFill, RV_MENU };
