const { fillTrace } = require("./top-up-burst-study");
const { fundingSchedule } = require("./top-up-local-reset-review");
const { priorDrawdowns, firstPullbackLag } = require("./top-up-pullback-ladder");
const { auditPullbackGateHistory } = require("./top-up-pullback-gate-audit");
const { buildCarryClock, breakEven } = require("./top-up-cash-carry");

const RATES = [0, 2, 4, 6], YEAR_MS = 365 * 86400000, EPS = 1e-8;
const mean = (xs) => xs.length ? xs.reduce((sum, n) => sum + n, 0) / xs.length : null;

function cashPositions(plan, amounts, lot) {
  let cash = 0;
  return plan.map(({ deposit }, i) => {
    cash += (deposit ? lot : 0) - amounts[i];
    if (cash < 0) throw new Error("Cash cannot be accrued on uncredited principal");
    return cash;
  });
}

function interestWeights(dates, growth) {
  const mark = dates.at(-1);
  // Earn on post-close principal, then compound the resulting interest in cash.
  return dates.slice(0, -1).map((date, i) => growth(date, dates[i + 1]) * (1 + growth(dates[i + 1], mark)));
}

function flatWeights(dates, percent) {
  const log = Math.log1p(percent / 100) / YEAR_MS;
  return interestWeights(dates, (a, b) => Math.expm1(log * (Date.parse(b) - Date.parse(a))));
}

function pairValues(baseValue, candidateValue, cashBase, cashCandidate, dates, proxyWeights) {
  const worth = (weights, cash) => weights.reduce((sum, factor, i) => sum + factor * cash[i], 0);
  const edge = (weights) => 100 * ((candidateValue + worth(weights, cashCandidate)) /
    (baseValue + worth(weights, cashBase)) - 1);
  const relative = (rate) => edge(flatWeights(dates, rate));
  const cashDominates = cashCandidate.slice(0, -1).every((postOrder, i) => postOrder >= cashBase[i]);
  const flatYieldEdgePercent = Object.fromEntries(RATES.map((rate) => [rate, relative(rate)]));
  return { flatYieldEdgePercent, proxyYieldEdgePercent: proxyWeights ? edge(proxyWeights) : null,
    breakEven: flatYieldEdgePercent[0] >= -EPS ? { status: "alreadyBreaksEven", annualPercent: 0 }
      : cashDominates ? breakEven(relative) : { status: "crossingCashPaths", annualPercent: null } };
}

function replayLane({ lookup, depths, days, from, mark, day, model, protocol, expectations, carryClock }) {
  const schedule = fundingSchedule(days, from, mark, String(day).padStart(2, "0")).slice(0, protocol.primaryMonths);
  if (schedule.length !== protocol.primaryMonths || days.at(-1)?.date !== mark) throw new Error("Cash audit needs the full frozen schedule");
  const depositIndices = new Set(schedule.map(({ index }) => index));
  const plan = days.map((row, i) => ({ ...row, i, deposit: depositIndices.has(i) }));
  const dates = plan.map(({ date }) => date);
  const principal = schedule.length * model.budgetCents;
  const early = fillTrace(plan, model.budgetCents, model);
  const cashEarly = cashPositions(plan, early.amounts, model.budgetCents);
  const proxyWeights = carryClock ? interestWeights(dates, carryClock) : null;
  return Object.fromEntries(protocol.levels.map((level) => {
    const known = expectations[level].edgesByPayday[day];
    if (known === null) return [level, null];
    const delays = schedule.map(({ index }) => firstPullbackLag(depths, lookup.get(days[index].date), level));
    const alternative = fillTrace(plan, model.budgetCents, model, delays);
    if (early.invested !== principal || alternative.invested !== principal ||
        Math.abs(100 * (alternative.markedFundCents / early.markedFundCents - 1) - known) > EPS) {
      throw new Error("The zero-interest cash replay must reproduce the frozen matched-principal comparison");
    }
    const cashAlternative = cashPositions(plan, alternative.amounts, model.budgetCents);
    return [level, pairValues(early.markedFundCents, alternative.markedFundCents, cashEarly, cashAlternative, dates, proxyWeights)];
  }));
}

function summarize(windows, protocol) {
  return Object.fromEntries(protocol.levels.map((level) => {
    const cohorts = windows.map(({ paydays }) => protocol.paydays.map((day) => paydays[day][level])).filter((lane) => lane.every(Boolean));
    const weakest = (rows, key, rate) => {
      const nums = rows.map((r) => rate === undefined ? r[key] : r[key][rate]);
      return nums.every(Number.isFinite) ? Math.min(...nums) : null;
    };
    const rates = cohorts.map((rows) => rows.every((r) => Number.isFinite(r.breakEven.annualPercent))
      ? Math.max(...rows.map((r) => r.breakEven.annualPercent)) : null).filter(Number.isFinite).sort((a, b) => a - b);
    const avgMin = (key, rate) => mean(cohorts.map((rows) => weakest(rows, key, rate)).filter(Number.isFinite));
    return [level, { comparableWindows: cohorts.length,
      atOrAboveEarliestOnAllPaydays: Object.fromEntries(RATES.map((rate) => [rate,
        cohorts.filter((rows) => weakest(rows, "flatYieldEdgePercent", rate) >= -EPS).length])),
      meanWorstPaydayEdgePercent: Object.fromEntries(RATES.map((rate) => [rate, avgMin("flatYieldEdgePercent", rate)])),
      proxyMeanWorstPaydayEdgePercent: avgMin("proxyYieldEdgePercent"),
      proxyWindowsAtOrAboveEarliestOnAllPaydays: cohorts.some((rows) => weakest(rows, "proxyYieldEdgePercent") !== null)
        ? cohorts.filter((rows) => weakest(rows, "proxyYieldEdgePercent") !== null &&
          weakest(rows, "proxyYieldEdgePercent") >= -EPS).length : null,
      breakEvenAllPaydays: rates.length ? { finiteWindows: rates.length, cheapestAnnualPercent: rates[0],
        medianAnnualPercent: (rates[Math.floor((rates.length - 1) / 2)] + rates[Math.ceil((rates.length - 1) / 2)]) / 2 } : null }];
  }));
}

function auditPullbackCarry({ market, rows, from, protocol, model, treasuryRates = null }) {
  const baseline = auditPullbackGateHistory({ market, rows, from, protocol, model });
  const carryClock = treasuryRates && buildCarryClock(treasuryRates, rows[0].date, rows.at(-1).date);
  const lookup = new Map(rows.map(({ date }, i) => [date, i]));
  const depths = priorDrawdowns(rows, market);
  const windows = baseline.windows.map(({ from, mark, thresholds }) => {
    const days = rows.filter(({ date }) => date >= from && date <= mark);
    return { from, mark, paydays: Object.fromEntries(protocol.paydays.map((day) => [day, replayLane({
      lookup, depths, days, from, mark, day, model, protocol, expectations: thresholds, carryClock
    })])) };
  });
  const disjoint = new Set(baseline.disjointStarts);
  return { scope: "historical_interest_overlay_without_changing_orders_or_frozen_rule",
    from, through: baseline.through, ratesAnnualPercent: RATES, cashProxy: treasuryRates ? "DGS3MO_lag2_calendar_days" : null,
    rolling: summarize(windows, protocol), disjoint: summarize(windows.filter(({ from }) => disjoint.has(from)), protocol),
    earliestImmature: baseline.earliestImmature, windows };
}

module.exports = { auditPullbackCarry, cashPositions, interestWeights, flatWeights, pairValues };
