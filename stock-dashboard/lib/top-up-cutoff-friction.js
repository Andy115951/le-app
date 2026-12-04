const { fillTrace } = require("./top-up-burst-study");
const { costExposure } = require("./top-up-joint-friction");

const FEES = [0, 10, 25], EPS = 1e-10;
const premiumRate = (bps) => bps / (10000 + bps);
const net = (lane, bps) => lane.grossPayoff - lane.movedPayoff * premiumRate(bps);

function cutoffCostBasis(plan, lot, protocol, lags) {
  const base = fillTrace(plan, lot, protocol);
  const actual = fillTrace(plan, lot, protocol, lags);
  if ([base, actual].some(({ invested }) => invested !== lags.length * lot)) {
    throw new Error("Every mixed-cutoff fee comparison must invest the same principal");
  }
  const { earliestUnits, candidateUnits, movedUnits } = costExposure([plan.map(({ date, nav }, i) =>
    ({ date, nav, earliestCents: base.amounts[i], candidateCents: actual.amounts[i] }))]);
  if (!(earliestUnits > 0)) throw new Error("Cutoff fee ratios need positive baseline units");
  return { weight: earliestUnits, grossPayoff: 100 * (candidateUnits - earliestUnits), movedPayoff: 100 * movedUnits };
}

function weakestCutoffFee(lanes, bps, cancelled = null) {
  let ratio = 0;
  for (let i = 0; i < 100; i++) {
    const missed = [];
    let numerator = 0, denominator = 0;
    for (const [index, pair] of lanes.entries()) {
      const [a, b] = pair.map((x) => index === cancelled ? 0 : net(x, bps));
      const late = b - ratio * pair[1].weight < a - ratio * pair[0].weight;
      if (late) missed.push(index);
      numerator += late ? b : a;
      denominator += pair[Number(late)].weight;
    }
    const edgePercent = numerator / denominator;
    if (Math.abs(edgePercent - ratio) <= EPS) return { missed, cancelled, edgePercent };
    ratio = edgePercent;
  }
  throw new Error("Mixed-cutoff fee bound failed to converge");
}

function weakestCutoffWithMissLimit(lanes, bps, cancelled, maxMissed) {
  if (!lanes.length || !Number.isSafeInteger(maxMissed) || maxMissed < 0) {
    throw new Error("Need paired lots and a nonnegative integer missed-cutoff limit");
  }
  if (maxMissed >= lanes.length) return weakestCutoffFee(lanes, bps, cancelled);
  const alternatives = lanes.map(([early, late], i) => {
    const a = i === cancelled ? 0 : net(early, bps);
    const b = i === cancelled ? 0 : net(late, bps);
    return { i, a, w: early.weight, delta: b - a, extraWeight: late.weight - early.weight };
  });
  const onTime = alternatives.reduce(({ value, weight }, { a, w }) => ({ value: value + a, weight: weight + w }),
    { value: 0, weight: 0 });
  let ratio = onTime.value / onTime.weight;
  for (let it = 0; it < 100; it++) {
    // For a proposed payoff ratio, only the most harmful affordable substitutions can minimize the residual.
    const chosen = alternatives.map((row) => ({ ...row, residual: row.delta - ratio * row.extraWeight }))
      .filter(({ residual }) => residual < 0).sort((a, b) => a.residual - b.residual || a.i - b.i).slice(0, maxMissed);
    const value = chosen.reduce((sum, { delta }) => sum + delta, onTime.value);
    const weight = chosen.reduce((sum, { extraWeight }) => sum + extraWeight, onTime.weight);
    const edgePercent = value / weight;
    if (Math.abs(edgePercent - ratio) <= EPS) return { edgePercent, cancelled, missed: chosen.map(({ i }) => i).sort((a, b) => a - b) };
    ratio = edgePercent;
  }
  throw new Error("Limited missed-cutoff bound failed to converge");
}

function minimumNetUnits(lanes, bps, cancelOne) {
  const weakest = lanes.map((pair) => Math.min(...pair.map((lane) => net(lane, bps))));
  const total = weakest.reduce((sum, value) => sum + value, 0);
  // For the sign check, optional cancellation can remove the most positive contribution.
  return cancelOne ? total - Math.max(0, ...weakest) : total;
}

function feeLimit(lanes, cancelOne) {
  let lo = 0, hi = 10000;
  if (minimumNetUnits(lanes, lo, cancelOne) <= EPS) return { status: "no_robust_gain_at_zero_fee", bps: null };
  if (minimumNetUnits(lanes, hi, cancelOne) > EPS) return { status: "above_test_range", bps: null };
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (minimumNetUnits(lanes, mid, cancelOne) > 0) lo = mid;
    else hi = mid;
  }
  return { status: "break_even", bps: (lo + hi) / 2 };
}

function auditCutoffFriction({ capacity, receipts, lot, protocol, lanes }) {
  const months = receipts.map(({ nominal }) => nominal.slice(0, 7));
  const optional = [null, ...lanes.flatMap((pair, i) => pair.some(({ lag }) => lag > 0) ? [i] : [])];
  const verify = ({ missed, cancelled, edgePercent }, premiumBps) => {
    const offsets = new Set(missed);
    const starts = new Set(receipts.map(({ index }, i) => index + Number(offsets.has(i))));
    const plan = capacity.map((row, i) => ({ ...row, i, deposit: starts.has(i) }));
    const lags = lanes.map((pair, i) => cancelled === i ? 0 : pair[Number(offsets.has(i))].lag);
    const basis = cutoffCostBasis(plan, lot, protocol, lags);
    if (Math.abs(net(basis, premiumBps) / basis.weight - edgePercent) > 10 * EPS) {
      throw new Error("Extremal fee and cancellation schedules must reconcile to the full queue");
    }
    return { missed: missed.map((i) => months[i]), cancelled: cancelled === null ? null : months[cancelled], edgePercent };
  };
  const byPremiumBps = Object.fromEntries(FEES.map((bps) => {
    const unchanged = weakestCutoffFee(lanes, bps);
    const cancelled = optional.slice(1).reduce((worst, i) => {
      const candidate = weakestCutoffFee(lanes, bps, i);
      return candidate.edgePercent < worst.edgePercent - EPS ? candidate : worst;
    }, unchanged);
    return [bps, { unchanged: verify(unchanged, bps), cancelUpToOne: verify(cancelled, bps) }];
  }));
  return { scope: "all_access_combinations_hypothetical_moved_fill_premium_not_fee_quotes",
    byPremiumBps, feeLimit: { unchanged: feeLimit(lanes, false), cancelUpToOne: feeLimit(lanes, true) } };
}

module.exports = { cutoffCostBasis, weakestCutoffFee, weakestCutoffWithMissLimit, auditCutoffFriction, feeLimit };
