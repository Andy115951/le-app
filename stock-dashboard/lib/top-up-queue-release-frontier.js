const { fillTrace } = require("./top-up-burst-study");
const { WAIT } = require("./top-up-pullback-ladder");

const MAX_LAG = 5, MAX_STATES = 50_000, EPS = 1e-8;
const ALL = [0, 1, 2, 3, 4, 5];
const DRAW_DOWN = ["under10", "10to15", "15to20", "atLeast20"];

function solveQueueRelease(plan, budgetCents, protocol, options, maxStates, trackCounts, maxLag, countFrom) {
  if (!Number.isInteger(maxLag) || maxLag < 1 || maxLag > WAIT ||
      !plan.length || !Number.isSafeInteger(budgetCents) || budgetCents <= 0 ||
      plan.some(({ i, headroom, minOrderCents, nav }, index) => i !== index ||
        !(headroom === Infinity || (Number.isSafeInteger(headroom) && headroom >= 0)) ||
        !Number.isSafeInteger(minOrderCents) || minOrderCents <= 0 || !(nav > 0 && Number.isFinite(nav)))) {
    throw new Error("Queue optimum requires exact capacity, a minimum order and a common price window");
  }
  const principal = budgetCents * options.length;
  if (!options.length || options.length !== plan.filter(({ deposit }) => deposit).length ||
      options.some((choices) => !choices.length || choices.some((lag) => !Number.isInteger(lag) || lag < 0 || lag > maxLag))) {
    throw new Error("Each deposit needs candidate release lags within the modeled deadline");
  }
  if (countFrom && (countFrom.length !== options.length || options.some((choices, i) => !choices.includes(countFrom[i])))) {
    throw new Error("The reference schedule must be an included choice for every deposit");
  }
  const tail = Math.floor(budgetCents * protocol.reservePercent / 100);
  const fee = 1 + protocol.purchaseFeeBps / 10000;
  const empty = Array(maxLag).fill(0);
  const start = { ready: 0, due: empty, waits: 0, best: { units: 0, lags: [] }, worst: { units: 0, lags: [] } };
  const keyFor = (ready, due, waits) => `${ready}:${due.join(",")}${trackCounts ? ":" + waits : ""}`;
  let reachable = new Map([[keyFor(0, empty, 0), start]]);
  let depositIndex = 0, maxStatesSeen = 1;
  for (const { deposit, headroom, minOrderCents, nav } of plan) {
    const choices = deposit ? options[depositIndex] : [0];
    const reference = countFrom?.[depositIndex] ?? 0;
    if (deposit) depositIndex++;
    const next = new Map();
    for (const state of reachable.values()) for (const lag of choices) {
      const due = [...state.due.slice(1), 0];
      let ready = state.ready + state.due[0];
      if (deposit) {
        ready += budgetCents - (lag ? tail : 0);
        if (lag) due[lag - 1] += tail;
      }
      const possible = Math.min(ready, headroom);
      const amount = possible >= minOrderCents ? possible : 0;
      ready -= amount;
      const added = amount / fee / nav;
      const waits = state.waits + Number(deposit && lag !== reference);
      // Equal available and scheduled cash implies the same future fills for every continuation.
      const key = keyFor(ready, due, waits);
      const saved = next.get(key) ?? { ready, due, waits };
      const update = (path) => ({ units: path.units + added, lags: deposit ? [...path.lags, lag] : path.lags });
      if (!saved.best || state.best.units + added > saved.best.units) saved.best = update(state.best);
      if (trackCounts && (!saved.worst || state.worst.units + added < saved.worst.units)) saved.worst = update(state.worst);
      next.set(key, saved);
      if (next.size > maxStates) return { status: "state_limit_reached" };
    }
    maxStatesSeen = Math.max(maxStatesSeen, next.size);
    reachable = next;
  }
  const isSettled = ({ ready, due }) => ready === 0 && due.every((n) => n === 0);
  const completed = [...reachable.values()].filter(isSettled)
    .sort((a, b) => a.waits - b.waits);
  if (!completed.length) return { status: "no_full_principal_path", maxStatesSeen };
  const reprice = ({ lags, units }) => {
    const trace = fillTrace(plan, budgetCents, protocol, lags);
    if (trace.invested !== principal || Math.abs(units * plan.at(-1).nav - trace.markedFundCents) > EPS * trace.markedFundCents) {
      throw new Error("Optimal queued state must reproduce the shared daily fill trace");
    }
    return trace.markedFundCents;
  };
  const result = { status: "priced", principalCents: principal, maxStatesSeen };
  if (!trackCounts) return { ...result, terminalCents: reprice(completed[0].best), lags: completed[0].best.lags };
  return { ...result, byWaitCount: completed.map(({ waits, worst, best }) =>
    ({ waits, lowerTerminalCents: reprice(worst), upperTerminalCents: reprice(best) })),
  ...(countFrom ? { deviationsWithUnmatchedPrincipal: [...new Set([...reachable.values()]
    .filter((state) => !isSettled(state)).map(({ waits }) => waits))].sort((a, b) => a - b) } : {}) };
}

function bestQueuedRelease(plan, budgetCents, protocol, options, maxStates = MAX_STATES, maxLag = MAX_LAG) {
  return solveQueueRelease(plan, budgetCents, protocol, options, maxStates, false, maxLag);
}

function queuedReleaseByWaitCount(plan, budgetCents, protocol, options, maxStates = MAX_STATES, maxLag = MAX_LAG) {
  return solveQueueRelease(plan, budgetCents, protocol, options, maxStates, true, maxLag);
}

function queuedReleaseByDeviationCount(plan, budgetCents, protocol, options, reference, maxLag) {
  if (!Array.isArray(reference)) throw new Error("Use the original release lags as the reference schedule");
  const result = solveQueueRelease(plan, budgetCents, protocol, options, MAX_STATES, true, maxLag, reference);
  if (result.status !== "priced") return result;
  const { byWaitCount, ...summary } = result;
  return { ...summary, byDeviationCount: byWaitCount.map(({ waits, ...row }) => ({ deviations: waits, ...row })) };
}

function sparseQueueFrontier(plan, budgetCents, protocol, lags, edge, full) {
  const byCount = queuedReleaseByWaitCount(plan, budgetCents, protocol, lags.map(() => ALL));
  const retimed = bestQueuedRelease(plan, budgetCents, protocol, lags.map((lag) => lag ? ALL : [0]));
  if (byCount.status !== "priced" || retimed.status !== "priced") {
    return { status: "unpriced", counts: byCount.status, retimed: retimed.status };
  }
  const signalWaits = lags.filter(Boolean).length;
  const counts = byCount.byWaitCount.map(({ waits, lowerTerminalCents, upperTerminalCents }) =>
    ({ waits, rangePercent: [edge(lowerTerminalCents), edge(upperTerminalCents)] }));
  if (Math.abs(Math.max(...counts.map(({ rangePercent }) => rangePercent[1])) - edge(full.terminalCents)) > EPS) {
    throw new Error("The wait-count partitions must reproduce the original global bound");
  }
  const atSignalCount = counts.find(({ waits }) => waits === signalWaits);
  if (!atSignalCount) throw new Error("An already priced strategy must appear in its wait-count partition");
  return { status: "priced", scope: "exact_shares_by_number_of_nonzero_requested_lags_not_prospective", signalWaits,
    retimeSignalDatesUpperPercent: edge(retimed.terminalCents),
    sameCountRangePercent: atSignalCount.rangePercent,
    atMostSignalCountUpperPercent: Math.max(...counts.filter(({ waits }) => waits <= signalWaits).map(({ rangePercent }) => rangePercent[1])),
    minWaitsToReachBps: Object.fromEntries([10, 25, 50].map((bps) =>
      [bps, counts.find(({ rangePercent }) => rangePercent[1] + EPS >= bps / 100)?.waits ?? null])),
    counts };
}

function queueReleaseFrontier(rows, deposits, budgetCents, protocol, lags, benchmark, depthAt = null) {
  const indices = new Set(deposits.map(({ index }) => index));
  const plan = rows.slice(deposits[0].index).map((row, i) => ({ ...row, i, deposit: indices.has(row.index) }));
  const principal = deposits.length * budgetCents;
  if (benchmark.earliest.queuedInvestedCents !== principal || benchmark.fixedFit.queuedInvestedCents !== principal) {
    return { status: "benchmark_not_fully_invested" };
  }
  const veto = bestQueuedRelease(plan, budgetCents, protocol, lags.map((lag) => [...new Set([0, lag])]));
  const full = bestQueuedRelease(plan, budgetCents, protocol, lags.map(() => ALL));
  if (veto.status !== "priced" || full.status !== "priced") return { status: "unpriced", veto: veto.status, full: full.status };
  const early = benchmark.earliest.queuedValueCents, signal = benchmark.fixedFit.queuedValueCents;
  const edge = (value) => {
    const difference = (value - early) / early * 100;
    return Math.abs(difference) <= EPS ? 0 : difference;
  };
  if (edge(veto.terminalCents) + EPS < Math.max(0, edge(signal)) || edge(full.terminalCents) + EPS < edge(veto.terminalCents)) {
    throw new Error("Broader release choices cannot lower the hindsight ceiling");
  }
  const bandCodes = depthAt ? deposits.map((row) => DRAW_DOWN.indexOf(depthAt(row).band)) : null;
  if (bandCodes?.includes(-1)) throw new Error("Drawdown gates require a valid prior-close band");
  const drawdownGates = bandCodes ? Object.fromEntries([10, 15, 20].map((threshold, i) => {
    const covered = bandCodes.map((band) => band > i);
    const optimum = bestQueuedRelease(plan, budgetCents, protocol, covered.map((enabled) => enabled ? ALL : [0]));
    if (optimum.status !== "priced") return [threshold, { status: optimum.status, coveredLots: covered.filter(Boolean).length }];
    const upperPercent = edge(optimum.terminalCents);
    if (upperPercent < -EPS || upperPercent > edge(full.terminalCents) + EPS) throw new Error("Restricted hindsight must stay inside the full bound");
    return [threshold, { status: "priced", coveredLots: covered.filter(Boolean).length, upperPercent }];
  })) : null;
  const sparse = sparseQueueFrontier(plan, budgetCents, protocol, lags, edge, full);
  if (sparse.status === "priced" && (edge(signal) < sparse.sameCountRangePercent[0] - EPS ||
      edge(signal) > sparse.sameCountRangePercent[1] + EPS || sparse.retimeSignalDatesUpperPercent + EPS < edge(veto.terminalCents) ||
      sparse.retimeSignalDatesUpperPercent > sparse.atMostSignalCountUpperPercent + EPS)) {
    throw new Error("Restricted frontiers must contain the original strategy in nested bounds");
  }
  return { status: "priced", scope: "exact_shared_queue_hindsight_not_deployable", principalCents: principal,
    signalVsEarliestPercent: edge(signal), vetoVsEarliestPercent: edge(veto.terminalCents),
    allLagsVsEarliestPercent: edge(full.terminalCents), improvementBeyondVetoPoints: edge(full.terminalCents) - edge(veto.terminalCents),
    maxStatesSeen: full.maxStatesSeen, ...(drawdownGates ? { drawdownGates } : {}),
    sparse };
}

module.exports = { bestQueuedRelease, queuedReleaseByWaitCount, queuedReleaseByDeviationCount, queueReleaseFrontier };
