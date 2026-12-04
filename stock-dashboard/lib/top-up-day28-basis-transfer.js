const { fillTrace } = require("./top-up-burst-study");
const { bestQueuedRelease, queuedReleaseByDeviationCount } = require("./top-up-queue-release-frontier");
const { valueInCny } = require("./top-up-fx-attribution");
const { fundingSchedule } = require("./top-up-local-reset-review");
const { configureCapacity } = require("./qdii-southern-terms-replay");
const { priorDrawdowns } = require("./top-up-pullback-ladder");

const EPS = 1e-8;
const SETTLEMENT_DAYS = 5;

function auditReleasePrecision({ plan, lot, protocol, lags, maxLag, baseline, optimum }) {
  const initialEdge = (optimum.markedFundCents / baseline.markedFundCents - 1) * 100;
  const summarize = (choices, deadline) => {
    const result = queuedReleaseByDeviationCount(plan, lot, protocol, choices, lags, deadline);
    if (result.status !== "priced") return { status: result.status };
    const edge = (value) => (value / baseline.markedFundCents - 1) * 100;
    const byDeviationCount = result.byDeviationCount.map(({ deviations, lowerTerminalCents, upperTerminalCents }) =>
      ({ deviations, worstEdgePercent: edge(lowerTerminalCents), bestEdgePercent: edge(upperTerminalCents) }));
    const zero = byDeviationCount.find(({ deviations }) => deviations === 0);
    if (!zero || Math.abs(zero.worstEdgePercent - initialEdge) > EPS || Math.abs(zero.bestEdgePercent - initialEdge) > EPS) {
      throw new Error("The unperturbed schedule must reproduce the original fund optimum");
    }
    const firstWithWorst = (predicate) =>
      byDeviationCount.find(({ deviations, worstEdgePercent }) => deviations > 0 && predicate(worstEdgePercent))?.deviations ?? null;
    return { status: result.status, byDeviationCount, maxStatesSeen: result.maxStatesSeen,
      deviationsWithUnmatchedPrincipal: result.deviationsWithUnmatchedPrincipal,
      minimumToEraseHalf: initialEdge > EPS ? firstWithWorst((value) => value <= initialEdge / 2 + EPS) : null,
      minimumToTieOrLose: firstWithWorst((value) => value <= EPS),
      minimumToLose: firstWithWorst((value) => value < -EPS) };
  };
  return { requestedWaits: lags.filter(Boolean).length, initialEdgePercent: initialEdge,
    cancelWaits: summarize(lags.map((lag) => lag ? [lag, 0] : [0]), maxLag),
    adjacentRelease: summarize(lags.map((lag) => lag ? [lag, lag - 1, lag + 1] : [0]), maxLag + 1) };
}

function priceQueueBasisTransfer({ capacity, deposits, basis, lot, protocol, maxLag, depths }) {
  if (!deposits.length) return { status: "no_mature_funding" };
  const start = deposits[0].index;
  const indices = new Set(deposits.map(({ index }) => index));
  const plans = Object.fromEntries(Object.entries(basis).map(([key, prices]) => [key,
    capacity.slice(start).map((row, i) => ({ ...row, i, nav: prices.get(row.date), deposit: indices.has(row.index) }))
  ]));
  const choices = deposits.map(() => Array.from({ length: maxLag + 1 }, (_, lag) => lag));
  const benchmark = Object.fromEntries(Object.entries(plans).map(([key, plan]) => [key, fillTrace(plan, lot, protocol)]));
  const fullyInvested = deposits.length * lot;
  if (!Object.values(benchmark).every(({ invested }) => invested === fullyInvested)) return { status: "unmatched_earliest_principal" };
  const optima = Object.fromEntries(Object.entries(plans).map(([key, plan]) => [key,
    bestQueuedRelease(plan, lot, protocol, choices, undefined, maxLag)
  ]));
  if (!Object.values(optima).every(({ status }) => status === "priced")) return { status: "unpriced_oracle" };

  const reprice = (lags) =>
    Object.fromEntries(Object.entries(plans).map(([valuedIn, plan]) => [valuedIn, fillTrace(plan, lot, protocol, lags)]));
  const traces = Object.fromEntries(Object.entries(optima).map(([chosenBy, { lags }]) => [chosenBy, reprice(lags)]));
  const changedDays = (a, b) => a.amounts.filter((amount, i) => amount !== b.amounts[i]).length;
  return { status: "fully_matched_hindsight", mark: capacity.at(-1).date, fundingMonths: deposits.length,
    investedCents: fullyInvested, maxLag,
    releasePrecision: auditReleasePrecision({ plan: plans.fund, lot, protocol, maxLag,
      lags: optima.fund.lags, baseline: benchmark.fund, optimum: traces.fund.fund }),
    schedules: Object.fromEntries(Object.entries(traces).map(([chosenBy, values]) => {
      const own = values[chosenBy], optimum = optima[chosenBy];
      const edgeVsEarliestPercent = Object.fromEntries(Object.entries(values).map(([valuedIn, actual]) => {
        const comparison = benchmark[valuedIn].markedFundCents;
        if (actual.invested !== fullyInvested || changedDays(actual, own) ||
            actual.markedFundCents > optima[valuedIn].terminalCents + EPS * comparison ||
            (valuedIn === chosenBy && Math.abs(actual.markedFundCents - optimum.terminalCents) > EPS * comparison)) {
          throw new Error("Repricing must preserve the filled principal, dated ledger and native optimum");
        }
        return [valuedIn, (actual.markedFundCents / comparison - 1) * 100];
      }));
      return [chosenBy, { lags: optimum.lags, filledDaysDifferentFromEarliest: changedDays(own, benchmark[chosenBy]),
        filledDaysDifferentFromNavOptimum: changedDays(own, traces.fund.fund), edgeVsEarliestPercent }];
    })),
    controls: depths ? Object.fromEntries(Object.entries({
      fixed: deposits.map(() => maxLag),
      nearHigh: deposits.map(({ index }) => {
        if (!Number.isFinite(depths[index])) throw new Error("Need a known closing drawdown at funding");
        return depths[index] < 1 - EPS ? maxLag : 0;
      })
    }).map(([key, lags]) => {
      const priced = reprice(lags).fund, reference = benchmark.fund;
      return [key, { waitedLots: lags.filter(Boolean).length, investedCents: priced.invested,
        fundEdgePercent: priced.invested === fullyInvested ? (priced.markedFundCents / reference.markedFundCents - 1) * 100 : null }];
    })) : null
  };
}

function auditDay28BasisTransfer({ market, rows, gross, rates, protocol }) {
  if (!rows.length || !gross.length || !rates.length) throw new Error("Need fund rows, total-return prices and dated FX");
  // Trim only the tail to a shared valuation; never delete an interior dealing session.
  const through = [rows.at(-1).date, gross.at(-1).date, rates.at(-1).date].sort()[0];
  const days = rows.filter(({ date }) => date <= through);
  if (!days.length) throw new Error("No common fund and proxy history");
  const byDate = (list) => new Map(list.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const usdPrice = byDate(market), grossByDate = byDate(gross);
  const usd = days.map(({ date }) => ({ date, nav: grossByDate.get(date) }));
  if (days.some(({ date }) => !usdPrice.has(date)) || usd.some(({ nav }) => !(nav > 0))) {
    throw new Error("Missing a modeled dealing session in a valuation basis");
  }
  const { cny, carriedMarks, oldestAge } = valueInCny(usd, rates);
  const priced = (list) => new Map(list.map(({ date, nav }) => [date, nav]));
  const basis = { usdPrice, usdTotal: priced(usd), cnyTotal: priced(cny), fund: priced(days) };
  const lagLimits = [1, 5], depths = priorDrawdowns(days, market);
  const deposits = fundingSchedule(days, days[0].date, days.at(-1).date, "28");
  if (deposits.some(({ index }) => index + Math.max(...lagLimits) + 1 + SETTLEMENT_DAYS >= days.length)) {
    throw new Error("The common funding schedule must allow the longest release and settlement buffer");
  }
  return { scope: "historical_hindsight_price_basis_transfer_not_a_strategy", mark: days.at(-1).date,
    modeledOpeningDays: days.length, fundingMonths: deposits.map(({ nominal }) => nominal.slice(0, 7)),
    priorFxCarryMarks: carriedMarks, maximumObservedFxAgeDays: oldestAge,
    scenarios: Object.fromEntries(["announced", "uncapped"].map((mode) => {
      const capacity = configureCapacity(days, protocol, mode);
      return [mode, Object.fromEntries([4000, 80000].map((lot) => [lot, Object.fromEntries(lagLimits
        .map((maxLag) => [maxLag, priceQueueBasisTransfer({ capacity, deposits, basis, lot, protocol, maxLag, depths })]))]))];
    }))
  };
}

module.exports = { auditDay28BasisTransfer, priceQueueBasisTransfer };
