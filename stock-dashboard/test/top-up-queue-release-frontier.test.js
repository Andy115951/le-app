const assert = require("node:assert/strict");
const test = require("node:test");
const { bestQueuedRelease, queuedReleaseByWaitCount, queuedReleaseByDeviationCount,
  queueReleaseFrontier } = require("../lib/top-up-queue-release-frontier");
const { fillTrace } = require("../lib/top-up-burst-study");

const protocol = { reservePercent: 50, purchaseFeeBps: 20 };
const budget = 400;
const plan = [100, 90, 110, 80, 120, 95, 85, 107, 91, 104, 100].map((nav, i) => ({
  i, index: i, nav, headroom: [100, 200, 0, 150, 400, 100, 120, 300][i] ?? 300,
  deposit: i < 3, minOrderCents: 100
}));

test("cash-state optimum equals brute force on overlapping deposits sharing a daily limit", () => {
  const choices = [[0, 1, 3], [0, 2, 5], [0, 1]];
  const full = choices[0].flatMap((a) => choices[1].flatMap((b) => choices[2].map((c) =>
    fillTrace(plan, budget, protocol, [a, b, c])))).filter(({ invested }) => invested === 3 * budget);
  const expected = Math.max(...full.map(({ markedFundCents }) => markedFundCents));
  const optimum = bestQueuedRelease(plan, budget, protocol, choices);
  assert.equal(optimum.status, "priced");
  assert.equal(optimum.principalCents, 3 * budget);
  assert.equal(optimum.terminalCents, expected);
  assert.ok(optimum.maxStatesSeen > 1);
  assert.equal(bestQueuedRelease(plan, budget, protocol, choices, 1).status, "state_limit_reached");
  assert.equal(bestQueuedRelease(plan.map((row) => ({ ...row, headroom: 0 })), budget, protocol, choices).status, "no_full_principal_path");
});

test("the extended 22-day state matches brute force under delayed releases and competing capacity", () => {
  const window = Array.from({ length: 35 }, (_, i) => ({
    i, nav: i === 22 || i === 27 ? 40 : 100 + i, headroom: i % 4 === 0 ? 0 : 300,
    minOrderCents: 100, deposit: i === 0 || i === 5
  }));
  const choices = [[0, 6, 22], [0, 20, 22]];
  const outcomes = choices[0].flatMap((a) => choices[1].map((b) => fillTrace(window, budget, protocol, [a, b])))
    .filter(({ invested }) => invested === 2 * budget);
  const best = bestQueuedRelease(window, budget, protocol, choices, undefined, 22);
  assert.equal(best.status, "priced");
  assert.equal(best.terminalCents, Math.max(...outcomes.map(({ markedFundCents }) => markedFundCents)));
  assert.throws(() => bestQueuedRelease(window, budget, protocol, choices), /modeled deadline/);
  assert.throws(() => bestQueuedRelease(window, budget, protocol, [[23], [0]], undefined, 22), /modeled deadline/);
});

test("allowing more lags and earlier depth gates preserves or raises the optimal attainable value", () => {
  const funded = plan.slice(0, 3), lags = [1, 3, 0];
  const priced = (actions) => {
    const trace = fillTrace(plan, budget, protocol, actions);
    return { queuedInvestedCents: trace.invested, queuedValueCents: trace.markedFundCents };
  };
  const result = queueReleaseFrontier(plan, funded, budget, protocol, lags,
    { earliest: priced([0, 0, 0]), fixedFit: priced(lags) }, ({ index }) =>
      ({ band: ["under10", "10to15", "15to20"][index] }));
  assert.equal(result.status, "priced");
  assert.ok(result.allLagsVsEarliestPercent >= result.vetoVsEarliestPercent);
  assert.ok(result.vetoVsEarliestPercent >= result.signalVsEarliestPercent);
  assert.deepEqual(result.drawdownGates[20], { status: "priced", coveredLots: 0, upperPercent: 0 });
  assert.equal(result.drawdownGates[15].coveredLots, 1);
  assert.equal(result.drawdownGates[10].coveredLots, 2);
  assert.ok(result.drawdownGates[10].upperPercent >= result.drawdownGates[15].upperPercent);
  assert.equal(result.sparse.signalWaits, 2);
  assert.ok(result.sparse.retimeSignalDatesUpperPercent >= result.vetoVsEarliestPercent);
  assert.ok(result.sparse.atMostSignalCountUpperPercent >= result.sparse.retimeSignalDatesUpperPercent);
  assert.deepEqual(result.sparse.counts[0], { waits: 0, rangePercent: [0, 0] });
});

test("wait-count bounds match brute force for both best and worst shared fills", () => {
  const choices = [[0, 1, 3], [0, 2, 5], [0, 1]];
  const all = choices[0].flatMap((a) => choices[1].flatMap((b) => choices[2].map((c) => {
    const lags = [a, b, c];
    return { waits: lags.filter(Boolean).length, ...fillTrace(plan, budget, protocol, lags) };
  }))).filter(({ invested }) => invested === 3 * budget);
  const byWaitCount = Array.from({ length: 4 }, (_, waits) => {
    const values = all.filter((row) => row.waits === waits).map(({ markedFundCents }) => markedFundCents);
    return { waits, lowerTerminalCents: Math.min(...values), upperTerminalCents: Math.max(...values) };
  });
  const result = queuedReleaseByWaitCount(plan, budget, protocol, choices);
  assert.equal(result.status, "priced");
  assert.deepEqual(result.byWaitCount, byWaitCount);
  assert.equal(queuedReleaseByWaitCount(plan, budget, protocol, choices, 1).status, "state_limit_reached");
});

test("exact deviations from an arbitrary funded schedule match enumeration and report partial fills", () => {
  const choices = [[0, 1, 3], [0, 2, 5], [0, 1]], reference = [1, 0, 0];
  const actions = choices[0].flatMap((a) => choices[1].flatMap((b) => choices[2].map((c) => [a, b, c])));
  const shortPlan = plan.slice(0, 8).map((row, i) => ({ ...row, headroom: [400, 800, 400][i] ?? 0 }));
  const counts = actions.map((lags) => ({ deviations: lags.filter((lag, i) => lag !== reference[i]).length,
    ...fillTrace(shortPlan, budget, protocol, lags) }));
  const report = queuedReleaseByDeviationCount(shortPlan, budget, protocol, choices, reference, 5);
  assert.equal(report.status, "priced");
  assert.deepEqual(report.byDeviationCount, [0, 1, 2, 3].flatMap((deviations) => {
    const values = counts.filter((row) => row.deviations === deviations && row.invested === 1200)
      .map(({ markedFundCents }) => markedFundCents);
    return values.length ? [{ deviations, lowerTerminalCents: Math.min(...values), upperTerminalCents: Math.max(...values) }] : [];
  }));
  const unfilled = [...new Set(counts.filter(({ invested }) => invested !== 1200)
    .map(({ deviations }) => deviations))].sort((a, b) => a - b);
  assert.ok(unfilled.length > 0);
  assert.deepEqual(report.deviationsWithUnmatchedPrincipal, unfilled);
  assert.throws(() => queuedReleaseByDeviationCount(plan, budget, protocol, choices, [4, 2, 0], 5), /reference schedule/);
});
