const { queuedReleaseByWaitCount } = require("./top-up-queue-release-frontier");

const EPS = 1e-8, HURDLES_BPS = [10, 25, 50, 100], COUNTS = [1, 2, 3, 5];

function summarizeWaitBudget(scored, edge, optimum, observedWaits, observedEdge = null) {
  if (scored.status !== "priced") return { status: scored.status };
  const byExactCount = scored.byWaitCount.map(({ waits, lowerTerminalCents, upperTerminalCents }) => ({
    waits, worstPercent: edge(lowerTerminalCents), bestPercent: edge(upperTerminalCents)
  }));
  const full = Math.max(...byExactCount.map(({ bestPercent }) => bestPercent));
  const baseline = byExactCount.find(({ waits }) => waits === 0);
  if (!baseline || Math.abs(baseline.worstPercent) > EPS || Math.abs(baseline.bestPercent) > EPS ||
      Math.abs(full - optimum) > EPS) {
    throw new Error("Wait-count optima must reconcile to the earliest baseline and unrestricted ceiling");
  }
  const observedRange = byExactCount.find(({ waits }) => waits === observedWaits) ?? null;
  if (Number.isFinite(observedEdge) && (!observedRange || observedEdge < observedRange.worstPercent - EPS ||
      observedEdge > observedRange.bestPercent + EPS)) {
    throw new Error("The priced original strategy must fit inside its exact wait-count range");
  }
  const limits = [...new Set([...COUNTS, observedWaits])].sort((a, b) => a - b);
  return { status: "priced", maxStatesSeen: scored.maxStatesSeen,
    atObservedWaitCount: observedRange, byExactCount,
    atMost: Object.fromEntries(limits.map((limit) => {
      const scoped = byExactCount.filter(({ waits }) => waits <= limit);
      return [limit, { worstPercent: Math.min(...scoped.map(({ worstPercent }) => worstPercent)),
        bestPercent: Math.max(...scoped.map(({ bestPercent }) => bestPercent)) }];
    })),
    minimumWaitsForBps: Object.fromEntries(HURDLES_BPS.map((bp) =>
      [bp, byExactCount.find(({ bestPercent }) => bestPercent + EPS >= bp / 100)?.waits ?? null]))
  };
}

function computeWaitBudget({ plan, lot, protocol, observedLags, edge, bounds, observedEdge, deadlines }) {
  const observedWaits = observedLags.filter(Boolean).length;
  return { observedWaits, byDeadline: Object.fromEntries(Object.entries(deadlines).map(([key, days]) => {
    const options = Array.from({ length: days + 1 }, (_, lag) => lag);
    const benchmark = bounds[key];
    if (benchmark.status !== "priced") return [days, { status: "unpriced_benchmark" }];
    const optimum = queuedReleaseByWaitCount(plan, lot, protocol, observedLags.map(() => options), undefined, days);
    return [days, summarizeWaitBudget(optimum, edge, benchmark.upperPercent, observedWaits,
      observedLags.every((lag) => lag <= days) ? observedEdge : null)];
  })) };
}

module.exports = { computeWaitBudget, summarizeWaitBudget };
