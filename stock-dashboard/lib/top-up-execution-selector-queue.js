const { matureQueuePlans } = require("./top-up-payoff-queue");
const { replaySouthernSharedQueue } = require("./qdii-southern-shared-queue");
const { CANDIDATES } = require("./top-up-execution-selector");

const PAYDAYS = [1, 14, 28];
const MODES = ["naive", "guarded"];
const BASIS = ["earliest", ...MODES];

function replaySchedule(rows, deposits, byMonth, lagsAt, budgetCents, protocol) {
  const lags = Object.fromEntries(MODES.map((mode) => [mode, deposits.map(({ date }) => {
    const policy = byMonth.get(date.slice(0, 7))[mode].policy;
    if (policy === "earliest") return 0;
    const lag = lagsAt.get(date)?.[policy];
    if (!Number.isInteger(lag) || lag < 0 || lag > 5) throw new Error("Queue scoring needs a priced release for the selected rule and date");
    return lag;
  })]));
  const comparePairs = MODES.map((mode) => [mode, "earliest"]);
  const run = (names, resolveLag, comparisons = []) => replaySouthernSharedQueue({
    rows, deposits, budgetCents, protocol, policies: names, resolveLag, comparePairs: comparisons
  });
  const result = run(BASIS, (key, i) => key === "earliest" ? 0 : lags[key][i], comparePairs);
  const report = (mode) => {
    const requestedWaits = lags[mode].filter(Boolean).length;
    const value = result.policies[mode];
    const reverts = result.fullyMatched ? lags[mode].flatMap((lag, index) => {
      if (!lag) return [];
      const trial = run(["earliest", mode], (key, i) => key === "earliest" || i === index ? 0 : lags[mode][i]);
      return [{ depositDate: deposits[index].date, afterRevertEdgePercent: trial.policies[mode].queuedEdgePercent }];
    }) : [];
    const scored = reverts.filter(({ afterRevertEdgePercent }) => afterRevertEdgePercent !== null);
    const worstSingleWaitReversion = scored.reduce((worst, row) => !worst ||
      row.afterRevertEdgePercent < worst.afterRevertEdgePercent ? row : worst, null);
    return { requestedWaits, investedCents: value.queuedInvestedCents, terminalEdgePercent: value.queuedEdgePercent,
      isolatedTerminalEdgePercent: value.isolatedEdgePercent, queueVsIsolationChangedFillDays: value.changedFillDays,
      changedFillDaysVsEarliest: result.fillComparisons.find(({ candidate }) => candidate === mode).changedFillDays,
      unscoredReversions: reverts.length - scored.length, worstSingleWaitReversion };
  };
  return { deposits: result.deposits, fullyMatched: result.fullyMatched, principalCents: result.principalCents,
    earliestInvestedCents: result.policies.earliest.queuedInvestedCents, modes: Object.fromEntries(MODES.map((mode) => [mode, report(mode)])) };
}

function replayExecutionSelectorQueue({ rows, selector, panels, protocol }) {
  if (protocol?.waitSessions !== 22 || protocol.reservePercent !== 50 || !rows.length) {
    throw new Error("Selector queue needs the half-lot strategy and its day-22 settlement buffer");
  }
  const plans = matureQueuePlans(rows, rows[0].date, protocol.waitSessions);
  const byMonth = new Map(plans.map((row) => [row.start.slice(0, 7), row]));
  const results = Object.entries(selector.bySize).map(([size, { decisions }]) => {
    const budgetCents = Number(size);
    const period = decisions.map(({ month }) => byMonth.get(month));
    if (!period.length) return [size, { status: "no_matched_selector_months" }];
    if (!Number.isSafeInteger(budgetCents) || budgetCents <= 0 || period.some((plan, i) => !plan ||
        (i && period[i - 1].next !== plan.start))) throw new Error("Selector queue needs continuous mature decision months");
    const choiceByMonth = new Map(decisions.map((decision) => [decision.month, decision]));
    if (decisions.some(({ month, cutoff, lastTrainingReady, ...decision }, i) => month !== cutoff.slice(0, 7) ||
        cutoff !== period[i].deposits[0].date || lastTrainingReady >= cutoff ||
        MODES.some((mode) => !["earliest", ...CANDIDATES].includes(decision[mode]?.policy)))) {
      throw new Error("Use the exact historical month-start selections and completed prior outcomes");
    }
    const markIndex = period.at(-1).markIndex;
    const lagsAt = new Map(panels[size].map(({ date, lags }) => [date, lags]));
    const paydays = Object.fromEntries(PAYDAYS.map((day, i) => [day, replaySchedule(rows.slice(0, markIndex + 1),
      period.map(({ deposits }) => deposits[i]), choiceByMonth, lagsAt, budgetCents, protocol)]));
    return [size, { status: Object.values(paydays).every(({ fullyMatched }) => fullyMatched) ? "scored" : "incomplete_deployment",
      from: period[0].start, throughFundingExclusive: period.at(-1).next, mark: rows[markIndex].date,
      months: period.length, paydays }];
  });
  return { scope: "historical_selector_frozen_single_lot_release_policies_shared_announced_capacity", bySize: Object.fromEntries(results) };
}

module.exports = { replayExecutionSelectorQueue };
