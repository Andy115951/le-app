const { fillTrace } = require("./top-up-burst-study");

const MAX_LAG = 5, EPS = 1e-8;

function cashProfile(plan, protocol, lags) {
  const deposits = plan.filter(({ deposit }) => deposit);
  const principalCents = deposits.length * protocol.budgetCents;
  if (!principalCents || lags.length !== deposits.length) throw new Error("Require one cash-duration decision per funded lot");
  const result = fillTrace(plan, protocol.budgetCents, protocol, lags);
  if (result.invested !== principalCents) return null;
  const cashDays = result.amounts.reduce((sum, amount, i) => sum + i * amount, 0) -
    deposits.reduce((sum, row) => sum + row.i * protocol.budgetCents, 0);
  return { principalCents, cashDays: cashDays / principalCents, terminalCents: result.markedFundCents };
}

function calibrateCashMix(target, profiles) {
  const sorted = [...profiles].sort((a, b) => a.cashDays - b.cashDays || a.lag - b.lag);
  const exact = profiles.filter(({ cashDays }) => Math.abs(cashDays - target) <= EPS).sort((a, b) => a.lag - b.lag)[0];
  if (exact) return [{ lag: exact.lag, weight: 1 }];
  const below = sorted.findLast(({ cashDays }) => cashDays < target);
  const low = below ? sorted.find(({ cashDays }) => cashDays === below.cashDays) : null;
  const high = sorted.find(({ cashDays }) => cashDays > target);
  if (!low || !high) return null;
  const weight = (target - low.cashDays) / (high.cashDays - low.cashDays);
  return [{ lag: low.lag, weight: 1 - weight }, { lag: high.lag, weight }];
}

function constantProfile(plan, protocol, lag) {
  return cashProfile(plan, protocol, plan.flatMap(({ deposit }) => deposit ? [lag] : []));
}

function valueCashMix(plan, protocol, mix) {
  const legs = mix.map(({ lag, weight }) => ({ weight, profile: constantProfile(plan, protocol, lag) }));
  if (legs.some(({ profile }) => !profile)) return null;
  const weighted = (key) => legs.reduce((sum, { profile, weight }) => sum + weight * profile[key], 0);
  return { principalCents: legs[0].profile.principalCents, cashDays: weighted("cashDays"), terminalCents: weighted("terminalCents") };
}

function balancedLags(mix, lots) {
  if (mix.length === 1) return Array(lots).fill(mix[0].lag);
  const [low, high] = mix;
  // The rounded prefix count never needs the total number of upcoming lots.
  return Array.from({ length: lots }, (_, i) =>
    Math.round((i + 1) * high.weight) > Math.round(i * high.weight) ? high.lag : low.lag);
}

function fitCashDuration(plan, protocol, lags) {
  const signal = cashProfile(plan, protocol, lags);
  const candidates = Array.from({ length: MAX_LAG + 1 }, (_, lag) => ({ lag, profile: constantProfile(plan, protocol, lag) }))
    .filter(({ profile }) => profile).map(({ lag, profile }) => ({ lag, cashDays: profile.cashDays }));
  const mix = signal && calibrateCashMix(signal.cashDays, candidates);
  if (!mix) return { status: "no_training_cash_match" };
  const fitted = valueCashMix(plan, protocol, mix);
  if (Math.abs(fitted.cashDays - signal.cashDays) > EPS) throw new Error("The training control must match duration, not terminal value");
  return { status: "matched", mark: plan.at(-1).date, signalCashDays: signal.cashDays, fixedCashDays: fitted.cashDays, mix };
}

function compareCashDuration(fit, plan, protocol, lags, { includeBalanced = false } = {}) {
  if (fit.status !== "matched") return fit;
  if (!plan.length || plan[0].date <= fit.mark) throw new Error("Cash-duration matching must precede every evaluation deposit");
  const signal = cashProfile(plan, protocol, lags);
  const fixed = valueCashMix(plan, protocol, fit.mix);
  const earliest = constantProfile(plan, protocol, 0);
  if (!signal || !fixed || !earliest) return { status: "unmatched_principal" };
  const edge = (value) => (value / earliest.terminalCents - 1) * 100;
  const signalEdge = edge(signal.terminalCents);
  const planned = includeBalanced ? balancedLags(fit.mix, lags.length) : null;
  const balanced = planned ? cashProfile(plan, protocol, planned) : null;
  const different = balanced ? planned.flatMap((lag, i) => lag !== lags[i] ? [i] : []) : [];
  const omissions = different.map((i) => cashProfile(plan, protocol, lags.map((lag, j) => i === j ? planned[j] : lag)));
  return { status: "priced", mark: plan.at(-1).date, principalCents: earliest.principalCents,
    signalCashDays: signal.cashDays, fixedCashDays: fixed.cashDays, signalMinusFixedCashDays: signal.cashDays - fixed.cashDays,
    sequentialEdgeVsEarliestPercent: signalEdge, fixedEdgeVsEarliestPercent: edge(fixed.terminalCents),
    sequentialMinusFixedPoints: signalEdge - edge(fixed.terminalCents),
    ...(planned ? { balanced: balanced ? { status: "priced", cashDays: balanced.cashDays, signalMinusCashDays: signal.cashDays - balanced.cashDays,
      changedFromSignal: different.length,
      edgeVsEarliestPercent: edge(balanced.terminalCents), signalMinusPoints: signalEdge - edge(balanced.terminalCents),
      worstRevertOnePoints: omissions.length && omissions.every(Boolean) ?
        Math.min(...omissions.map(({ terminalCents }) => edge(terminalCents) - edge(balanced.terminalCents))) : null } :
      { status: "unmatched_principal" } } : {}) };
}

module.exports = { balancedLags, cashProfile, calibrateCashMix, fitCashDuration, compareCashDuration };
