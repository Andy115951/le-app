const { configureCapacity } = require("./qdii-southern-terms-replay");
const { replaySouthernSharedQueue } = require("./qdii-southern-shared-queue");
const { fundingSchedule } = require("./top-up-local-reset-review");
const { priorDrawdowns, firstPullbackLag, WAIT } = require("./top-up-pullback-ladder");
const { isDate } = require("./drawdown-vxn-study");
const { bestQueuedRelease } = require("./top-up-queue-release-frontier");
const { computeWaitBudget } = require("./top-up-day28-wait-budget");
const { auditQueueArrivalSpread } = require("./top-up-day28-queue-arrival");

const PAYDAY = "28", FIXED_WAIT = 5, LOTS = [4000, 80000];
const POLICIES = ["earliest", "nearHighFive", "pullbackOne", "fixedFive"];
const EPS = 1e-8;

function hindsightBounds({ rows, deposits, lot, protocol, lags, queue, includeWaitBudget }) {
  if (queue.policies.earliest.queuedInvestedCents !== queue.principalCents) {
    return { status: "earliest_unmatched_principal" };
  }
  const indices = new Set(deposits.map(({ index }) => index));
  const plan = rows.slice(deposits[0].index).map((row, i) => ({ ...row, i, deposit: indices.has(row.index) }));
  const baseline = queue.policies.earliest.queuedValueCents;
  const edge = (value) => {
    const percent = 100 * (value / baseline - 1);
    return Math.abs(percent) <= EPS ? 0 : percent;
  };
  const all = Array.from({ length: WAIT + 1 }, (_, lag) => lag);
  const free = lags.map(() => all);
  const optimizers = {
    vetoOriginal: lags.map((lag) => lag ? [0, lag] : [0]),
    retimeOnlyNearHigh: lags.map((lag) => lag ? all : [0]),
    anyLotUpToFive: lags.map(() => all.slice(0, FIXED_WAIT + 1)),
    anyLotUpToTwentyTwo: free
  };
  const bounds = Object.fromEntries(Object.entries(optimizers).map(([key, choices]) => {
    const result = bestQueuedRelease(plan, lot, protocol, choices, undefined, WAIT);
    return [key, { status: result.status, upperPercent: result.status === "priced" ? edge(result.terminalCents) : null,
      maxStatesSeen: result.maxStatesSeen ?? null }];
  }));
  const { vetoOriginal: veto, retimeOnlyNearHigh: near, anyLotUpToFive: five, anyLotUpToTwentyTwo: full } = bounds;
  const fullyPriced = Object.values(bounds).every(({ status }) => status === "priced");
  if (fullyPriced && (veto.upperPercent < -EPS || near.upperPercent + EPS < veto.upperPercent ||
      full.upperPercent + EPS < Math.max(near.upperPercent, five.upperPercent) ||
      (queue.fullyMatched && veto.upperPercent + EPS < queue.policies.pullbackOne.queuedEdgePercent))) {
    throw new Error("Nested hindsight choices must enclose every included fully invested rule");
  }
  return { status: fullyPriced ? "priced" : "unpriced", bounds,
    ...(includeWaitBudget ? { waitBudget: computeWaitBudget({ plan, lot, protocol, observedLags: lags,
      edge, bounds, observedEdge: queue.policies.pullbackOne.queuedEdgePercent,
      deadlines: { anyLotUpToFive: FIXED_WAIT, anyLotUpToTwentyTwo: WAIT } }) } : {}) };
}

function replayDay28Queue({ market, rows, deposits, lot, protocol, includeFrontier = false, includeWaitBudget = false }) {
  if (!deposits.length) return { status: "no_mature_funding", fundingMonths: [] };
  const depths = priorDrawdowns(rows, market);
  const lags = deposits.map(({ index }) => firstPullbackLag(depths, index, 1));
  const resolveLag = (policy, i) => {
    switch (policy) {
      case "earliest": return 0;
      case "nearHighFive": return lags[i] > 0 ? FIXED_WAIT : 0;
      case "pullbackOne": return lags[i];
      case "fixedFive": return FIXED_WAIT;
      default: throw new Error("Unknown fixed-policy queue control");
    }
  };
  const queue = replaySouthernSharedQueue({ rows, deposits, budgetCents: lot, protocol, policies: POLICIES,
    resolveLag, comparePairs: POLICIES.slice(1).map((key) => [key, "earliest"]) });
  return { status: queue.fullyMatched ? "fully_matched" : "unmatched_principal", mark: queue.mark,
    fundingMonths: deposits.map(({ nominal }) => nominal.slice(0, 7)), nearHighLots: lags.filter((lag) => lag > 0).length,
    matchedPrincipalCents: queue.fullyMatched ? queue.principalCents : null, fundedCents: queue.principalCents,
    policies: Object.fromEntries(queue.fillComparisons.map(({ candidate, changedFillDays }) => {
      const result = queue.policies[candidate];
      return [candidate, { edgePercent: result.queuedEdgePercent, investedCents: result.queuedInvestedCents,
        waitingCents: queue.principalCents - result.queuedInvestedCents, changedFillDays }];
    })),
    earliest: { investedCents: queue.policies.earliest.queuedInvestedCents,
      waitingCents: queue.principalCents - queue.policies.earliest.queuedInvestedCents,
      terminalCents: queue.policies.earliest.queuedValueCents },
    ...(includeFrontier || includeWaitBudget ? { hindsight: hindsightBounds({ rows, deposits, lot, protocol, lags, queue, includeWaitBudget }) } : {}) };
}

function auditSouthernDay28Queue({ market, rows, protocol, includeFrontier = false, includeWaitBudget = false, includeArrivalSpread = false }) {
  if (!rows.length || rows.some(({ date, index, grossCents, nav, minOrderCents }, i) => !isDate(date) ||
      (i && rows[i - 1].date >= date) || index !== i || !Number.isSafeInteger(grossCents) || grossCents < 0 ||
      !Number.isSafeInteger(minOrderCents) || minOrderCents <= 0 || !Number.isFinite(nav) || nav <= 0) ||
      protocol.waitSessions !== WAIT || protocol.reservePercent !== 50 || protocol.ordinaryCents < 0) {
    throw new Error("Use the continuous notice replay with the fixed historical modeling terms");
  }
  const through = rows.at(-1).date;
  const byCapacity = Object.fromEntries(["announced", "uncapped"].map((mode) => [mode, configureCapacity(rows, protocol, mode)]));
  const periods = { full: rows[0].date, tightened: "2026-07-21", afterThreeFundCutoff: "2026-09-11" };
  return { scope: "historical_announcement_proxy_same_funded_principal_no_actual_orders",
    payday: Number(PAYDAY), nearHighPercent: 1, fixedWait: FIXED_WAIT, through, ordinaryCents: protocol.ordinaryCents,
    periods: Object.fromEntries(Object.entries(periods).map(([period, from]) => {
      const deposits = fundingSchedule(rows, from, through, PAYDAY).map((row) => ({ ...row, date: rows[row.index].date }));
      const lots = Object.fromEntries(LOTS.map((lot) => {
        const outcomes = Object.fromEntries(Object.entries(byCapacity).map(([mode, capacityRows]) => [mode,
          replayDay28Queue({ market, rows: capacityRows, deposits, lot, protocol, includeFrontier, includeWaitBudget })]));
        const { announced, uncapped } = outcomes;
        const earliestAnnouncedVsUncappedPercent = [announced, uncapped].every((row) =>
          row.fundedCents > 0 && row.earliest.investedCents === row.fundedCents)
          ? 100 * (announced.earliest.terminalCents / uncapped.earliest.terminalCents - 1) : null;
        const arrivalSpread = includeArrivalSpread ? Object.fromEntries(Object.entries(byCapacity).map(([mode, capacityRows]) => {
          const spread = auditQueueArrivalSpread({ market, rows: capacityRows, deposits, lot, protocol });
          const unshifted = spread.fixed?.[0], prior = outcomes[mode];
          if (unshifted?.matched && prior.status === "fully_matched" && spread.fundingMonths.length === prior.fundingMonths.length &&
              (Math.abs(unshifted.grossEdgePercent - prior.policies.pullbackOne.edgePercent) > EPS ||
                unshifted.changedFillDays !== prior.policies.pullbackOne.changedFillDays)) {
            throw new Error("Unshifted matched fills must reproduce the original queue comparison");
          }
          return [mode, spread];
        })) : null;
        return [lot, { ...outcomes, earliestAnnouncedVsUncappedPercent, ...(arrivalSpread ? { arrivalSpread } : {}) }];
      }));
      return [period, { from, lots }];
    })) };
}

module.exports = { auditSouthernDay28Queue, replayDay28Queue };
