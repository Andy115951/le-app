const { fillTrace } = require("./top-up-burst-study");
const { informationFrontier } = require("./top-up-information-frontier");

const EPS = 1e-8;
const SHORT_SPANS = [1, 3, 5];
const sum = (numbers) => numbers.reduce((total, n) => total + n, 0);
const agrees = (a, b) => Math.abs(a - b) <= EPS * Math.max(1, Math.abs(a), Math.abs(b));

function releaseMatrix(plan, active, protocol, maxLag) {
  const indices = plan.flatMap(({ deposit }, i) => deposit ? [i] : []);
  if (!indices.length || indices.length !== active.length) throw new Error("Need one signal decision per funded lot");
  const fullPrincipal = indices.length * protocol.budgetCents;
  const replay = (rows, lags) => fillTrace(rows, protocol.budgetCents, protocol, lags);
  const markNav = plan.at(-1).nav;
  const lots = [];
  for (const [i, start] of indices.entries()) {
    const block = plan.slice(start, indices[i + 1]).map((row, j) => ({ ...row, i: j }));
    const choices = Array.from({ length: maxLag + 1 }, (_, lag) => replay(block, [lag]));
    const firstUnsettledLag = choices.findIndex(({ invested }) => invested !== protocol.budgetCents);
    if (firstUnsettledLag !== -1) {
      return { failure: { status: "unproven_lot_independence", lots: indices.length, firstUnsettledLot: block[0].date }, firstUnsettledLag };
    }
    // Fully settled blocks cannot compete for a later lot's daily quota.
    const revalue = ({ markedFundCents }) => markedFundCents * markNav / block.at(-1).nav;
    lots.push({ values: choices.map(revalue), active: active[i] });
  }
  const value = (lags) => sum(lots.map((lot, i) => lot.values[lags[i]]));
  const reference = sum(lots.map(({ values }) => values[0]));
  const verifiedTrace = (lags) => {
    if (lags.length !== indices.length || lags.some((lag) => !Number.isInteger(lag) || lag < 0 || lag > maxLag)) {
      throw new Error("Each funded lot needs an eligible release lag");
    }
    const terminal = value(lags);
    const trace = replay(plan, lags);
    if (trace.invested !== fullPrincipal || !agrees(terminal, trace.markedFundCents)) {
      throw new Error("Disjoint lots must reconcile to the shared daily queue and same principal");
    }
    return trace;
  };
  const score = (lags) => {
    verifiedTrace(lags);
    return { waits: lags.filter(Boolean).length, edgeVsEarliestPercent: (value(lags) / reference - 1) * 100 };
  };
  let baselineAmounts;
  const executionImpact = (lags) => {
    const trace = verifiedTrace(lags);
    baselineAmounts ??= verifiedTrace(indices.map(() => 0)).amounts;
    const execution = { intendedWaitLots: lags.filter(Boolean).length, changedFillLots: 0, changedFillDays: 0, movedPrincipalCents: 0 };
    for (const [lot, start] of indices.entries()) {
      let changed = false;
      for (let i = start; i < (indices[lot + 1] ?? plan.length); i++) {
        const delta = trace.amounts[i] - baselineAmounts[i];
        if (!delta) continue;
        changed = true;
        execution.changedFillDays++;
        // With equal invested principal, count cash shifted to other dates only once.
        execution.movedPrincipalCents += Math.max(0, delta);
      }
      if (changed) execution.changedFillLots++;
    }
    return execution;
  };
  return { lots, score, executionImpact, principalCents: fullPrincipal, mark: plan.at(-1).date };
}

function oneDayCeiling(plan, active, protocol, { includeFrontier = false, includeExecution = false } = {}) {
  const matrix = releaseMatrix(plan, active, protocol, 1);
  if (matrix.failure) return matrix.failure;
  const { score, principalCents, mark } = matrix;
  const lots = matrix.lots.map(({ values: [early, late], active }) => ({ early, late, active }));
  const past = active.map(Number);
  const sorted = lots.map(({ late, early }, i) => ({ i, delta: late - early })).sort((a, b) => b.delta - a.delta);
  const top = new Set(sorted.slice(0, past.filter(Boolean).length).map(({ i }) => i));
  const beneficial = ({ late, early }) => late > early;
  const strategies = {
    earliest: lots.map(() => 0), alwaysWait: lots.map(() => 1), observedSignal: past,
    allDatesBest: lots.map((lot) => Number(beneficial(lot))),
    allDatesWorst: lots.map(({ late, early }) => Number(late < early)),
    sameWaitCountBest: lots.map((_, i) => Number(top.has(i))),
    signalDatesBest: lots.map((lot) => Number(lot.active && beneficial(lot)))
  };
  return { status: "priced", scope: "historical_two_release_choices_not_prospective",
    lots: lots.length, principalCents, mark,
    positiveWaitLots: lots.filter(beneficial).length, positiveSignalLots: lots.filter((lot) => lot.active && beneficial(lot)).length,
    policies: Object.fromEntries(Object.entries(strategies).map(([key, lags]) => [key, score(lags)])),
    ...(includeExecution ? { execution: Object.fromEntries(Object.entries(strategies).map(([key, lags]) =>
      [key, matrix.executionImpact(lags)])) } : {}),
    ...(includeFrontier ? { informationFrontier: informationFrontier(matrix, 1) } : {}) };
}

function shortSpanCeiling(plan, active, protocol) {
  return SHORT_SPANS.map((maxLag) => {
    const matrix = releaseMatrix(plan, active, protocol, maxLag);
    if (matrix.failure) return { maxLag, ...matrix.failure, firstUnsettledLag: matrix.firstUnsettledLag };
    const { lots, score, principalCents, mark } = matrix;
    const best = lots.map(({ values }) => values.reduce((iBest, v, i) => v > values[iBest] ? i : iBest, 0));
    const worst = lots.map(({ values }) => values.reduce((iWorst, v, i) => v < values[iWorst] ? i : iWorst, 0));
    const strategies = {
      allDatesBest: best,
      allDatesWorst: worst,
      signalDatesBest: best.map((lag, i) => active[i] ? lag : 0),
      fixedDelay: lots.map(() => maxLag),
      signalDelay: active.map((a) => a ? maxLag : 0)
    };
    return { maxLag, status: "priced", scope: "historical_short_release_choice_bounds_not_prospective",
      lots: lots.length, principalCents, mark,
      policies: Object.fromEntries(Object.entries(strategies).map(([key, lags]) => [key, score(lags)])) };
  });
}

module.exports = { oneDayCeiling, releaseMatrix, shortSpanCeiling };
