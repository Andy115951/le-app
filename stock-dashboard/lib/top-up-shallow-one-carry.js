const { auditShallowOneHistory } = require("./top-up-shallow-one-history");
const { priorDrawdowns } = require("./top-up-pullback-ladder");
const { fundingSchedule } = require("./top-up-local-reset-review");
const { fillTrace } = require("./top-up-burst-study");
const { cashPositions, flatWeights, interestWeights } = require("./top-up-pullback-carry");
const { buildCarryClock, breakEven } = require("./top-up-cash-carry");

const RATES = [0, 2, 4, 6], EPS = 1e-8;
const YEAR_MS = 365 * 86_400_000;
const mean = (xs) => xs.length ? xs.reduce((sum, value) => sum + value, 0) / xs.length : null;
const carry = (cash, weights) => weights.reduce((sum, weight, i) => sum + weight * cash[i], 0);
const delta = (candidate, control) => 100 * (candidate / control - 1);

function priceShallowCarryLane({ days, deposits, model, protocol, priorScore, proxyClock }) {
  const original = new Set(deposits.map(({ index }) => index));
  if (deposits.length !== priorScore.fundedMonths || original.size !== deposits.length) {
    throw new Error("Carry scenario needs the original funding dates");
  }
  const plan = days.map((row, i) => ({ ...row, i, deposit: original.has(i) }));
  const dates = plan.map(({ date }) => date);
  const lags = deposits.map(({ index }) => {
    const hit = plan.slice(index, index + protocol.tailWait).findIndex(({ depth }) => depth + EPS >= protocol.drawdownPercent);
    return hit < 0 ? protocol.tailWait : hit;
  });
  const make = (delays) => {
    const { markedFundCents, invested, amounts } = fillTrace(plan, model.budgetCents, model, delays);
    if (invested !== priorScore.principalCents) throw new Error("Cash carry must not change matched principal");
    return { fund: markedFundCents, cash: cashPositions(plan, amounts, model.budgetCents) };
  };
  const [early, ...fixed] = protocol.fixedControls.map((lag) => make(deposits.map(() => lag)));
  const signal = make(lags);
  const estimate = (weights) => {
    const value = ({ fund, cash }) => fund + carry(cash, weights);
    const best = Math.max(...fixed.map(value));
    const actual = value(signal), baseline = value(early);
    return { versusEarliestPercent: delta(actual, baseline), versusBestFixedWaitPercent: delta(actual, best) };
  };
  const atRate = (rate) => estimate(flatWeights(dates, rate));
  const flat = Object.fromEntries(RATES.map((rate) => [rate, atRate(rate)]));
  if (["versusEarliestPercent", "versusBestFixedWaitPercent"].some((key) => Math.abs(flat[0][key] - priorScore[key]) > EPS)) {
    throw new Error("Zero-interest carry must reproduce the exact frozen score");
  }
  const hurdle = protocol.minEdgePercent;
  const multiple = 1 + hurdle / 100;
  const netCash = signal.cash.slice(0, -1).map((value, i) => value - multiple * early.cash[i]);
  const monotoneAtHurdle = netCash.every((value) => value >= 0);
  const stamps = dates.map((date) => Date.parse(date));
  const terms = netCash.flatMap((cents, i) => cents ? [{ cents, lag: (stamps[i + 1] - stamps[i]) / YEAR_MS,
    after: (stamps.at(-1) - stamps[i + 1]) / YEAR_MS }] : []);
  const gapAt = (rate) => {
    const log = Math.log1p(rate / 100);
    const paid = terms.reduce((sum, { cents, lag, after }) =>
      sum + cents * Math.expm1(log * lag) * Math.exp(log * after), 0);
    return 100 * (signal.fund - multiple * early.fund + paid) / early.fund;
  };
  const requiredForHurdle = flat[0].versusEarliestPercent + EPS >= hurdle ? { status: "alreadyBreaksEven", annualPercent: 0 } :
    monotoneAtHurdle ? breakEven(gapAt) :
      { status: "not_monotonic_under_cash_paths", annualPercent: null };
  return { flat, proxy: proxyClock ? estimate(interestWeights(dates, proxyClock)) : null, requiredForHurdle };
}

function summarize(windows, days, threshold, select) {
  const paired = windows.map(({ paydays }) => days.map((day) => select(paydays[day]))).filter((results) => results.every(Boolean));
  const weakest = paired.map((rows) => Math.min(...rows.map(({ versusEarliestPercent }) => versusEarliestPercent)));
  return { matchedWindows: paired.length, meanWeakestPaydayEdgePercent: mean(weakest),
    bestWeakestPaydayEdgePercent: weakest.length ? Math.max(...weakest) : null,
    allPaydaysAhead: weakest.filter((edge) => edge > EPS).length,
    allPaydaysClearReturnHurdle: weakest.filter((edge) => edge + EPS >= threshold).length,
    allPaydaysBeatFixedControls: paired.filter((rows) => rows.every(({ versusBestFixedWaitPercent }) => versusBestFixedWaitPercent > EPS)).length };
}

function auditShallowOneCarry({ rows, market, from, model, protocol, treasuryRates = null, horizons }) {
  const baseline = auditShallowOneHistory({ rows, market, from, model, protocol, horizons });
  const depths = priorDrawdowns(rows, market);
  const daily = rows.map((row, i) => ({ ...row, depth: depths[i] }));
  const proxyClock = treasuryRates ? buildCarryClock(treasuryRates, rows[0].date, rows.at(-1).date) : null;
  const list = (windows) => ({
    flat: Object.fromEntries(RATES.map((rate) => [rate, summarize(windows, protocol.paydays, protocol.minEdgePercent, (row) => row?.flat?.[rate])])),
    proxy: treasuryRates ? summarize(windows, protocol.paydays, protocol.minEdgePercent, (row) => row?.proxy) : null
  });
  return { scope: "retrospective_unchanged_fills_cash_yield_sensitivity_not_entire_forward_gate",
    ratesAnnualPercent: RATES, treasuryProxy: treasuryRates ? "DGS3MO_lag2_calendar_days_USD_only" : null,
    horizons: baseline.horizons.map(({ windows, months, disjointStarts }) => {
      const replayed = windows.map(({ from, mark, paydays }) => {
        const days = daily.filter(({ date }) => date >= from && date <= mark);
        return { from, mark, paydays: Object.fromEntries(protocol.paydays.map((day) => {
          const priorScore = paydays[day];
          const deposits = fundingSchedule(days, from, mark, String(day).padStart(2, "0")).slice(0, months);
          return [day, priorScore.status === "mature" ? priceShallowCarryLane({ days, deposits, model, protocol, priorScore, proxyClock }) : null];
        })) };
      });
      const disjoint = new Set(disjointStarts);
      const rates = replayed.map(({ paydays }) => protocol.paydays.map((day) => paydays[day]?.requiredForHurdle.annualPercent))
        .filter((values) => values.every(Number.isFinite)).map((values) => Math.max(...values)).sort((a, b) => a - b);
      return { months, rolling: list(replayed), disjoint: list(replayed.filter(({ from }) => disjoint.has(from))),
        requiredCashYield: { finiteWindows: rates.length, lowestAnnualPercent: rates[0] ?? null }, windows: replayed };
    }) };
}

module.exports = { auditShallowOneCarry, priceShallowCarryLane };
