const { challengerLag, fillTrace } = require("./top-up-burst-study");

function replaySouthernSharedQueue({ rows, deposits, budgetCents, protocol, policies, resolveLag, comparePairs = [],
  trackIsolation = true }) {
  const principalCents = budgetCents * deposits.length;
  if (!deposits.length) return { deposits: [], mark: null, principalCents, fullyMatched: false, policies: {} };
  const first = deposits[0].index;
  const depositIndices = new Set(deposits.map(({ index }) => index));
  const plan = rows.slice(first).map((day, i) => ({ ...day, i, deposit: depositIndices.has(day.index) }));
  const outcomes = policies.map((policy) => {
    const lags = deposits.map(({ index }, i) => resolveLag?.(policy, i) ?? (policy === "earliest" ? 0 :
      challengerLag(policy, rows.slice(index, index + protocol.waitSessions + 1), protocol)));
    const queued = fillTrace(plan, budgetCents, protocol, lags);
    const queuedResult = {
      policy, queuedInvestedCents: queued.invested, queuedValueCents: queued.markedFundCents + principalCents - queued.invested,
      lastQueuedFill: plan[queued.amounts.findLastIndex((amount) => amount > 0)]?.date ?? null, queuedTrace: queued.amounts
    };
    if (!trackIsolation) return queuedResult;
    const combinedIsolated = Array(plan.length).fill(0);
    let isolatedValueCents = 0, isolatedInvestedCents = 0;
    for (const [j, { index }] of deposits.entries()) {
      const offset = index - first;
      const individual = plan.slice(offset).map((row, i) => ({ ...row, i, deposit: i === 0 }));
      const result = fillTrace(individual, budgetCents, protocol, [lags[j]]);
      isolatedValueCents += result.markedFundCents + budgetCents - result.invested;
      isolatedInvestedCents += result.invested;
      for (const [i, amount] of result.amounts.entries()) combinedIsolated[offset + i] += amount;
    }
    const excess = combinedIsolated.map((amount, i) => Math.max(0, amount - plan[i].headroom));
    return {
      ...queuedResult, isolatedInvestedCents, isolatedValueCents,
      daysOverbookedInIsolation: excess.filter((amount) => amount > 0).length,
      overbookedInIsolationCents: excess.reduce((sum, amount) => sum + amount, 0),
      changedFillDays: queued.amounts.filter((amount, i) => amount !== combinedIsolated[i]).length
    };
  });
  const earliest = outcomes.find(({ policy }) => policy === "earliest");
  const fullyMatched = outcomes.every((row) => row.queuedInvestedCents === principalCents &&
    (!trackIsolation || row.isolatedInvestedCents === principalCents));
  return {
    deposits: deposits.map(({ date }) => date), mark: plan.at(-1).date, principalCents, fullyMatched,
    policies: Object.fromEntries(outcomes.map(({ policy, queuedTrace, ...row }) => [policy, { ...row,
      queuedEdgePercent: fullyMatched ? (row.queuedValueCents / earliest.queuedValueCents - 1) * 100 : null,
      isolatedEdgePercent: fullyMatched && trackIsolation ? (row.isolatedValueCents / earliest.isolatedValueCents - 1) * 100 : null
    }])),
    ...(comparePairs.length ? { fillComparisons: comparePairs.map(([candidate, control]) => {
      const find = (policy) => outcomes.find((row) => row.policy === policy);
      const first = find(candidate), second = find(control);
      return { candidate, control, changedFillDays: first.queuedTrace.filter((amount, i) => amount !== second.queuedTrace[i]).length,
        terminalDifferencePoints: fullyMatched ? (first.queuedValueCents - second.queuedValueCents) / earliest.queuedValueCents * 100 : null };
    }) } : {})
  };
}

module.exports = { replaySouthernSharedQueue };
