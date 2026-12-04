const { fillTrace } = require("./top-up-burst-study");

const BPS = [0, 5, 10, 25, 50], EPS = 1e-8;

function frictionCurve({ rawValue, movedValue }, bp) {
  return rawValue - movedValue * bp / (10000 + bp);
}

function crossing(candidate, control) {
  const delta = candidate.rawValue - control.rawValue, moved = candidate.movedValue - control.movedValue;
  if (Math.abs(delta) < EPS) return { breakEvenBps: 0, direction: "starts_tied" };
  if (delta * moved <= 0 || Math.abs(moved) <= Math.abs(delta)) return { breakEvenBps: null, direction: "no_finite_crossing" };
  const ratio = delta / moved;
  return { breakEvenBps: 10000 * ratio / (1 - ratio), direction: delta > 0 ? "loses_lead" : "overtakes" };
}

function auditFillFriction({ rows, deposits, endIndex, budgetCents, protocol, strategies }) {
  const start = deposits[0].index, principal = budgetCents * deposits.length;
  const funded = new Set(deposits.map(({ index }) => index));
  const plan = rows.slice(start, endIndex + 1).map((row, i) => ({ ...row, i, deposit: funded.has(row.index) }));
  const trace = (lags) => fillTrace(plan, budgetCents, protocol, lags);
  const original = trace(deposits.map(() => 0));
  const arms = Object.fromEntries(Object.entries(strategies).map(([name, lags]) => [name, trace(lags)]));
  if ([original, ...Object.values(arms)].some((result) => result.invested !== principal)) return { status: "unmatched_principal" };
  const impact = (result) => {
    const moved = result.amounts.map((amount, i) => Math.max(0, amount - original.amounts[i]));
    if (moved.reduce((sum, amount, i) => sum + amount - Math.max(0, original.amounts[i] - result.amounts[i]), 0) !== 0) {
      throw new Error("Matched fills must move the same principal in and out");
    }
    return { movedCents: moved.reduce((sum, n) => sum + n, 0), rawValue: result.markedFundCents,
      movedValue: moved.reduce((sum, n, i) => sum + n / (1 + protocol.purchaseFeeBps / 10000) / plan[i].nav * plan.at(-1).nav, 0) };
  };
  const baseline = { rawValue: original.markedFundCents, movedValue: 0 };
  const values = Object.fromEntries(Object.entries(arms).map(([key, result]) => [key, impact(result)]));
  const relative = (a, b, bp) => 100 * (frictionCurve(a, bp) - frictionCurve(b, bp)) / baseline.rawValue;
  const opponents = ["price", "fixed"].filter((key) => values[key]);
  return { status: "priced", results: Object.fromEntries(Object.entries(values).map(([name, value]) => [name, {
    movedPrincipalPercent: 100 * value.movedCents / principal, crossingVsEarliest: crossing(value, baseline),
    edgeVsEarliest: BPS.map((bps) => ({ bps, edgePercent: relative(value, baseline, bps) }))
  }])), ...(values.withRelative ? { relativeAgainst: Object.fromEntries(opponents.map((key) => [key, {
    crossing: crossing(values.withRelative, values[key]),
    edgePoints: BPS.map((bps) => ({ bps, points: relative(values.withRelative, values[key], bps) }))
  }])) } : {}) };
}

module.exports = { auditFillFriction, crossing, frictionCurve };
