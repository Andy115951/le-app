const { configureCapacity } = require("./qdii-southern-terms-replay");
const { fundingDates } = require("./top-up-short-wait");
const { fillTrace } = require("./top-up-burst-study");
const { bestDelayedFills } = require("./top-up-review-stage-delay-bound");
const { costExposure, netEdge } = require("./top-up-joint-friction");

const DAYS = [1, 14, 28];
const DELAYS = [1, 2, 5];
const PREMIUMS = [0, 10];
const sum = (numbers) => numbers.reduce((a, b) => a + b, 0);
const EPS = 1e-8;

function solveFifoCorridor(plan, earliest, maxDelay, premiumBps) {
  // The cumulative lower and upper bounds coincide at these boundaries.
  const cuts = [0, ...plan.flatMap(({ deposit }, i) => i > 0 && deposit &&
    earliest.slice(Math.max(0, i - maxDelay), i).every((n) => n === 0) ? [i] : []), plan.length];
  const amounts = [];
  let weightedEdge = 0;
  for (let j = 1; j < cuts.length; j++) {
    const block = plan.slice(cuts[j - 1], cuts[j]);
    const baseline = earliest.slice(cuts[j - 1], cuts[j]);
    const blockUnits = sum(block.map(({ nav }, i) => baseline[i] / nav));
    if (!blockUnits) {
      amounts.push(...baseline);
      continue;
    }
    const result = bestDelayedFills(block, baseline, maxDelay, premiumBps);
    weightedEdge += blockUnits * result.edgePercent;
    amounts.push(...result.amounts);
  }
  let cumulativeEarly = 0, cumulativeDelayed = 0;
  const prefix = earliest.map((amount, i) => {
    cumulativeEarly += amount;
    cumulativeDelayed += amounts[i];
    return { cumulativeEarly, cumulativeDelayed };
  });
  if (cumulativeEarly !== cumulativeDelayed || prefix.some((r, i) => r.cumulativeDelayed > r.cumulativeEarly ||
    r.cumulativeDelayed < (prefix[i - maxDelay]?.cumulativeEarly ?? 0))) {
    throw new Error("Combined FIFO witness exceeded the full queue corridor");
  }
  const { earliestUnits, candidateUnits, movedUnits } = costExposure(plan.map(({ nav }, i) => ({
    date: i, nav, earliestCents: earliest[i], candidateCents: amounts[i]
  })));
  const edgePercent = Math.max(0, netEdge(100 * (candidateUnits / earliestUnits - 1), movedUnits / earliestUnits, 0, premiumBps, 0));
  if (!Number.isFinite(edgePercent) || Math.abs(edgePercent - weightedEdge / earliestUnits) > EPS) {
    throw new Error("Combined FIFO witness must recover the weighted optimal edge");
  }
  return { edgePercent, amounts };
}

function priceFifoWindow(plan, protocol) {
  const funded = plan.filter(({ deposit }) => deposit).length;
  const principalCents = funded * protocol.budgetCents;
  if (!funded) return null;
  const baseline = fillTrace(plan, protocol.budgetCents, protocol);
  if (baseline.invested !== principalCents) return { status: "unsettled_earliest", funded, principalCents, mark: plan.at(-1).date };
  const horizons = DELAYS.map((maxDelay) => ({
    maxDelay,
    costs: PREMIUMS.map((premiumBps) => {
      const result = solveFifoCorridor(plan, baseline.amounts, maxDelay, premiumBps);
      if (sum(result.amounts) !== principalCents) throw new Error("FIFO ceiling must spend the same principal as earliest");
      const movedCents = sum(result.amounts.map((amount, i) => Math.max(0, amount - baseline.amounts[i])));
      return { premiumBps, edgePercent: result.edgePercent, witnessMovedCents: movedCents };
    })
  }));
  for (const [i, { costs }] of horizons.entries()) {
    if (costs[1].edgePercent > costs[0].edgePercent + EPS ||
        (i > 0 && costs.some(({ edgePercent }, j) => edgePercent < horizons[i - 1].costs[j].edgePercent - EPS))) {
      throw new Error("FIFO ceiling must shrink with cost and grow with choice");
    }
  }
  return { status: "exact_historical_not_a_rule", funded, principalCents, mark: plan.at(-1).date, horizons };
}

function auditSouthernFifoCeilings(rows, protocol, { from, recentFrom }) {
  const amounts = [...new Set([protocol.budgetCents, 2 * 20000, 4 * 20000])];
  const modes = ["announced", "constant200"];
  const scenarios = Object.fromEntries(modes.map((mode) => {
    const days = configureCapacity(rows, protocol, mode);
    const replay = (lots, budgetCents) => {
      if (!lots.length) return null;
      const dates = new Set(lots.map(({ date }) => date));
      const plan = days.slice(lots[0].index, lots.at(-1).index + protocol.waitSessions + 1)
        .map((row, i) => ({ ...row, i, deposit: dates.has(row.date) }));
      return priceFifoWindow(plan, { ...protocol, budgetCents });
    };
    return [mode, amounts.map((budgetCents) => ({
      budgetCents,
      bySchedule: Object.fromEntries(DAYS.map((day) => {
        const lots = fundingDates(days, day).filter(({ scheduledDate, index }) => scheduledDate >= from && days[index + protocol.waitSessions]);
        return [day, { all: replay(lots, budgetCents), recent: replay(lots.filter(({ scheduledDate }) => scheduledDate >= recentFrom), budgetCents) }];
      }))
    }))];
  }));
  return { scope: "exact_hindsight_fifo_delay_from_earliest_fills_same_principal_not_a_prediction", scenarios };
}

module.exports = { priceFifoWindow, auditSouthernFifoCeilings, solveFifoCorridor };
