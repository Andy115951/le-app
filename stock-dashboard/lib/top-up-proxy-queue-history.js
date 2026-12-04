const { pairedFundCalendars } = require("./top-up-fund-nav-transfer");
const { attachShortWaitSignals } = require("./top-up-short-wait");
const { matureQueuePlans } = require("./top-up-payoff-queue");
const { fillTrace } = require("./top-up-burst-study");

const FROM = "2020-01-01", LAST_FUNDING_EXCLUSIVE = "2024-01-01", THROUGH = "2024-03-28";
const PAYDAYS = [1, 14, 28], EPS = 1e-8;
const mean = (xs) => xs.reduce((sum, value) => sum + value, 0) / xs.length;
const rotate = (lags, offset) => [...lags.slice(offset), ...lags.slice(0, offset)];

function auditMonthlyLagRotation({ rows, deposits, lags, protocol }) {
  if (deposits.length < 2 || deposits.length !== lags.length ||
      lags.some((lag) => ![0, 1, 3, 5].includes(lag))) throw new Error("Use paired mature extra deposits and fixed payoff lags");
  if (protocol.reservePercent !== 50 || protocol.budgetCents % 2 !== 0 ||
      rows.some(({ headroom, minOrderCents }) => headroom !== Infinity || minOrderCents > protocol.budgetCents / 2)) {
    throw new Error("Lag rotation needs full half-lot availability so cash exposure is matched");
  }
  const principal = protocol.budgetCents * deposits.length;
  const dates = new Set(deposits.map(({ index }) => index));
  if (dates.size !== deposits.length) throw new Error("Each extra deposit needs a distinct modeled day");
  const plan = rows.slice(deposits[0].index).map((row, i) => ({ ...row, i, deposit: dates.has(row.index) }));
  const price = (delays) => {
    const filled = fillTrace(plan, protocol.budgetCents, protocol, delays);
    if (filled.invested !== principal) throw new Error("Each timing or control arm must fully deploy the same extra principal");
    return filled.markedFundCents;
  };
  const baseline = price(lags.map(() => 0));
  const strategy = price(lags);
  const edge = (value) => {
    const difference = (value / baseline - 1) * 100;
    return Math.abs(difference) < EPS ? 0 : difference;
  };
  const controls = lags.slice(1).map((_, i) => price(rotate(lags, i + 1)));
  const seasonal = controls.filter((_, i) => (i + 1) % 12 === 0);
  const against = (alternatives) => alternatives.length ? {
    alternatives: alternatives.length, meanEdgePercent: edge(mean(alternatives)),
    signalVsMeanPoints: edge(strategy) - edge(mean(alternatives)),
    beaten: alternatives.filter((value) => edge(strategy) > edge(value) + EPS).length
  } : null;
  const canceled = lags.flatMap((lag, i) => lag > 0
    ? [edge(price(lags.map((delay, j) => j === i ? 0 : delay)))] : []);
  return { edgeVsEarliestPercent: edge(strategy), rotations: against(controls), seasonalRotations: against(seasonal),
    edgeWithoutBestWaitPercent: canceled.length ? Math.min(...canceled) : null };
}

function auditProxyQueueHistory({ market, cathay, other, protocol, fit }) {
  const exchange = new Set(market.map(({ date }) => date));
  const share = (series) => series.filter(({ date }) => exchange.has(date));
  const { calendar, unmatchedDates, rows } = pairedFundCalendars({ reference: share(cathay), other: share(other),
    from: FROM, through: THROUGH });
  if (calendar.at(-1) !== THROUGH) throw new Error("Historical queue needs its common settlement endpoint");
  const labeled = attachShortWaitSignals(rows[0].map((row, index) => ({ ...row, index })), market);
  const months = matureQueuePlans(labeled, FROM, protocol.waitSessions).filter(({ start }) => start < LAST_FUNDING_EXCLUSIVE);
  if (months.length !== 48 || months[0].start !== FROM || months.at(-1).next !== LAST_FUNDING_EXCLUSIVE) {
    throw new Error("Historical queue needs all 48 complete funding months before the Southern study");
  }
  const early = months.filter(({ start }) => start < "2022-01-01");
  const earlyMark = calendar[early.at(-1).markIndex];
  const late = months.filter(({ start }) => start > earlyMark);
  const score = (block) => ({ from: block[0].start, fundingThroughExclusive: block.at(-1).next,
    mark: calendar[block.at(-1).markIndex], months: block.length,
    paydays: Object.fromEntries(PAYDAYS.map((payday, i) => {
      const deposits = block.map((month) => month.deposits[i]);
      const variants = Object.fromEntries(["ndx", "xndx"].map((basis) => {
        const lags = deposits.map((row) => fit.decide(basis, row));
        const valuations = rows.map((one) => auditMonthlyLagRotation({
          rows: one.slice(0, block.at(-1).markIndex + 1).map((row, index) => ({ ...row, index })), deposits, lags, protocol
        }));
        return [basis, { waits: deposits.flatMap(({ date }, j) => lags[j] ? [{ date, lag: lags[j] }] : []),
          halfLotDealingDays: lags.reduce((sum, lag) => sum + lag, 0), cathay: valuations[0], other: valuations[1] }];
      }));
      return [payday, variants];
    })) });
  return { scope: "historical_same_nasdaq_decisions_two_nav_valuations_no_verified_fund_capacity",
    from: FROM, through: THROUGH, commonModeledDays: calendar.length, unmatchedDates,
    training: { through: fit.through, testFrom: fit.testFrom, matchedTrainingLots: fit.matchedTrainingLots },
    full: score(months), disjoint: [score(early), score(late)] };
}

module.exports = { auditProxyQueueHistory, auditMonthlyLagRotation };
