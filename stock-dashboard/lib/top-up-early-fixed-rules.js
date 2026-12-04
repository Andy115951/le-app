const { actionablePaydaySchedule } = require("./top-up-actionable-payday");
const { hypotheticalHeadroom, MODELED_CAP_CENTS } = require("./top-up-capacity-training-labels");
const { cutoffCostBasis } = require("./top-up-cutoff-friction");
const { attachNormalizedDrop } = require("./top-up-normalized-signal");
const { priorDrawdowns, firstPullbackLag, WAIT } = require("./top-up-pullback-ladder");

const PAYDAYS = ["01", "14", "28"];
const LOTS = [80000, 4000], PREMIUM_BPS = 10;
const WINDOWS = [
  ["1987-01-01", "1989-12-31"],
  ["1987-01-01", "1987-12-31"],
  ["1988-01-01", "1989-12-31"]
];

function replayEarlyFixedWindow({ market, protocol, from, through, lot }) {
  if (protocol.waitSessions !== WAIT || protocol.reservePercent !== 50) {
    throw new Error("Early fixed-rule replay requires the original half-lot and 22-session protocol");
  }
  const rows = market.filter(({ date }) => date >= from && date <= through)
    .map(({ date, adjustedClose }) => ({ date, nav: adjustedClose, minOrderCents: 100 }));
  const prices = hypotheticalHeadroom(rows, protocol);
  const signals = attachNormalizedDrop(rows, market);
  const depths = priorDrawdowns(rows, market);
  const policies = {
    fixedOne: () => 1,
    drop2: (i) => Number(signals[i].bucket === "drop"),
    normalizedDrop: (i) => Number(signals[i].normalizedDrop),
    pullback1: (i) => firstPullbackLag(depths, i, 1)
  };
  const months = (receipts) => receipts.map(({ nominal }) => nominal.slice(0, 7));
  const matched = actionablePaydaySchedule(rows, from, through, { payday: "28", accessOffset: 1, matchAllPaydays: true });
  if (!matched.length) throw new Error("No fully settled early funding months");
  const common = new Set(months(matched));
  const results = PAYDAYS.map((payday) => {
    const receipts = actionablePaydaySchedule(rows, from, through, { payday, accessOffset: 1 })
      .filter(({ nominal }) => common.has(nominal.slice(0, 7)));
    if (months(receipts).join() !== months(matched).join()) throw new Error("Paydays must use identical early funding months");
    const access = [0, 1].map((offset) => {
      const starts = receipts.map(({ index }) => index + offset);
      const deposits = new Set(starts);
      const plan = prices.map((row, i) => ({ ...row, i, deposit: deposits.has(i) }));
      const evaluate = (lags) => cutoffCostBasis(plan, lot, protocol, lags);
      const net = ({ grossPayoff, movedPayoff, weight }) =>
        (grossPayoff - movedPayoff * PREMIUM_BPS / (10000 + PREMIUM_BPS)) / weight;
      return { offset, rules: Object.fromEntries(Object.entries(policies).map(([name, lagAt]) => {
        const lags = starts.map(lagAt), basis = evaluate(lags), edgePercent = net(basis);
        const worstWithOneSkippedWait = Math.min(edgePercent, ...lags.flatMap((lag, i) =>
          lag ? [net(evaluate(lags.map((value, j) => i === j ? 0 : value)))] : []));
        return [name, { waits: lags.filter(Boolean).length, changedFills: basis.movedPayoff > 0, edgePercent, worstWithOneSkippedWait }];
      })) };
    });
    return { payday, access };
  });
  return { from, through, mark: rows.at(-1).date, fundingMonths: months(matched), principalCents: matched.length * lot, results };
}

function auditEarlyFixedRules({ market, protocol }) {
  return { scope: "selected_rules_early_index_proxy_not_historical_fund_access",
    modeledGrossCapCents: MODELED_CAP_CENTS, movedFillPremiumBps: PREMIUM_BPS,
    lots: LOTS.map((lot) => ({ lotCents: lot,
      windows: WINDOWS.map(([from, through]) => replayEarlyFixedWindow({ market, protocol, from, through, lot })) })) };
}

module.exports = { auditEarlyFixedRules, replayEarlyFixedWindow };
