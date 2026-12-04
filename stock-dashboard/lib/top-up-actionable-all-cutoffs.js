const { fillTrace } = require("./top-up-burst-study");
const { priceSparseFriction } = require("./top-up-day28-sparse-consensus");
const { cutoffCostBasis, auditCutoffFriction } = require("./top-up-cutoff-friction");
const { auditCutoffAttribution } = require("./top-up-cutoff-oracle");

const EPS = 1e-10;

function cutoffExtreme(lanes, count, highest = false) {
  if (!Number.isInteger(count) || count < 0 || count > lanes.length) throw new Error("Invalid number of missed cutoffs");
  const sum = (offsets) => {
    let weight = 0, payoff = 0;
    for (const [i, pair] of lanes.entries()) {
      const x = pair[offsets.has(i) ? 1 : 0];
      weight += x.weight;
      payoff += x.payoff;
    }
    return payoff / weight;
  };
  let estimate = sum(new Set());
  for (let iter = 0; iter < 100; iter++) {
    // A trial ratio turns payoff/units into an additive ranking at a fixed miss count.
    const ranked = lanes.map(([a, b], i) =>
      ({ i, delta: b.payoff - a.payoff - estimate * (b.weight - a.weight) }));
    ranked.sort((a, b) => (highest ? b.delta - a.delta : a.delta - b.delta) || a.i - b.i);
    const missed = ranked.slice(0, count).map(({ i }) => i).sort((a, b) => a - b);
    const edgePercent = sum(new Set(missed));
    if (Math.abs(edgePercent - estimate) <= EPS) return { missed, edgePercent };
    estimate = edgePercent;
  }
  throw new Error("Mixed-cutoff payoff bound failed to converge");
}

function auditAllCutoffPatterns({ capacity, receipts, choose, lot, protocol, includeFriction = false, includeAttribution = false }) {
  if (!receipts.length) throw new Error("Mixed-cutoff bounds require mature receipts");
  const months = receipts.map(({ nominal }) => nominal.slice(0, 7));
  const lanes = receipts.map(({ index }, i) => [0, 1].map((offset) => {
    const start = index + offset, through = receipts[i + 1]?.index ?? capacity.length;
    const lag = choose(start, offset);
    if (start >= through || !Number.isInteger(lag) || lag < 0 || lag > protocol.waitSessions) {
      throw new Error("Each cutoff lane must start before the next lot with an eligible delay");
    }
    const days = capacity.slice(start, through).map((row, j) => ({ ...row, i: j, deposit: !j }));
    const comparison = priceSparseFriction(days, lot, protocol, [lag], false);
    if (!comparison) throw new Error("Both cutoff lanes must settle before the earliest next lot; cannot combine payoffs");
    const base = fillTrace(days, lot, protocol, [0]);
    const weight = base.markedFundCents / days.at(-1).nav;
    if (!(weight > 0)) throw new Error("Mixed-cutoff payoff weights need positive units");
    return { weight, payoff: weight * comparison.netAt10BpsPercent, lag,
      ...(includeFriction ? { basis: { ...cutoffCostBasis(days, lot, protocol, [lag]), lag } } : {}) };
  }));
  function verify({ missed, edgePercent }) {
    const late = new Set(missed);
    const starts = new Set(receipts.map(({ index }, i) => index + Number(late.has(i))));
    const lags = lanes.map((pair, i) => pair[Number(late.has(i))].lag);
    const plan = capacity.map((row, i) => ({ ...row, i, deposit: starts.has(i) }));
    const result = priceSparseFriction(plan, lot, protocol, lags, false);
    if (!result || Math.abs(result.netAt10BpsPercent - edgePercent) > 10 * EPS) {
      throw new Error("An extremal mixed-cutoff schedule must reconcile to the full shared-queue replay");
    }
    return { missed: missed.map((i) => months[i]), edgePercent };
  }
  const byMissCount = Array.from({ length: lanes.length + 1 }, (_, k) =>
    ({ count: k, weakest: verify(cutoffExtreme(lanes, k)), strongest: verify(cutoffExtreme(lanes, k, true)) }));
  return { scope: "exhaustive_cutoff_pattern_bounds_not_access_probabilities", months,
    mark: capacity.at(-1).date, patternsCovered: (2n ** BigInt(lanes.length)).toString(),
    firstNegativeMissCount: byMissCount.find(({ weakest }) => weakest.edgePercent < -EPS)?.count ?? null,
    byMissCount, ...(includeFriction ? { jointFriction: auditCutoffFriction({ capacity, receipts, lot, protocol,
      lanes: lanes.map((pair) => pair.map(({ basis }) => basis)) }) } : {}),
    ...(includeAttribution ? { attribution: auditCutoffAttribution({ capacity, receipts, choose, lot, protocol,
      observedEdgePercent: Math.min(...byMissCount.map(({ weakest }) => weakest.edgePercent)) }) } : {}) };
}

module.exports = { cutoffExtreme, auditAllCutoffPatterns };
