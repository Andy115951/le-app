const POLICIES = ["dip3", "dual3"];
const EPS = 1e-9;
const mean = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const fillDays = ({ trace, investedCents }) => trace.reduce((sum, amount, i) => sum + i * amount, 0) / investedCents;

function selectLag(training, policy, budgetCents, maxLag, replay) {
  const target = mean(training.map(({ outcomes }) => fillDays(outcomes[policy])));
  let best = null;
  for (let lag = 0; lag <= maxLag; lag++) {
    const fixed = training.map((row) => replay(row, lag, false));
    if (fixed.some(({ investedCents }) => investedCents !== budgetCents)) continue;
    const days = mean(fixed.map(fillDays));
    const gap = Math.abs(target - days);
    if (!best || gap < best.gap - EPS) best = { lag, days, gap };
  }
  return best ? { fixedWaitSessions: best.lag, signalFillDays: target, fixedFillDays: best.days } : null;
}

function compareTest(windows, policy, fixedWaitSessions, budgetCents, replay) {
  const pairs = windows.map((row) => ({ earliest: row.outcomes.earliest, signal: row.outcomes[policy],
    fixed: replay(row, fixedWaitSessions, true) })).filter(({ fixed }) => fixed.investedCents === budgetCents);
  return {
    matchedArrivals: pairs.length, excludedUnequalPrincipal: windows.length - pairs.length,
    signalFillDays: mean(pairs.map(({ signal }) => fillDays(signal))),
    fixedFillDays: mean(pairs.map(({ fixed }) => fillDays(fixed))),
    signalTerminalEdgeVsEarliestPercent: mean(pairs.map(({ signal, earliest }) =>
      (signal.valueCents / earliest.valueCents - 1) * 100)),
    fixedTerminalEdgeVsEarliestPercent: mean(pairs.map(({ fixed, earliest }) =>
      (fixed.valueCents / earliest.valueCents - 1) * 100)),
    terminalSignalMinusFixedPoints: mean(pairs.map(({ fixed, signal, earliest }) =>
      (signal.valueCents - fixed.valueCents) / earliest.valueCents * 100)),
    drawdownImprovementVsFixedPoints: mean(pairs.map(({ fixed, signal }) =>
      fixed.risk.maxDrawdownPercent - signal.risk.maxDrawdownPercent))
  };
}

function buildCashControl({ windows, budgetCents, maxLag, replay }) {
  const years = [...new Set(windows.map(({ day }) => day.date.slice(0, 4)))].sort();
  return years.slice(1).map((year) => {
    const previous = String(Number(year) - 1);
    const cutoff = year + "-01-01";
    const training = windows.filter(({ day, mark }) => day.date.startsWith(previous) && mark < cutoff);
    const testing = windows.filter(({ day }) => day.date.startsWith(year));
    return {
      year, trainingYear: previous, trainingArrivals: training.length, testingArrivals: testing.length,
      latestTrainingMark: training.at(-1)?.mark ?? null,
      policies: Object.fromEntries(POLICIES.map((policy) => {
        const calibration = training.length ? selectLag(training, policy, budgetCents, maxLag, replay) : null;
        return [policy, calibration
          ? { calibration, test: compareTest(testing, policy, calibration.fixedWaitSessions, budgetCents, replay) }
          : null];
      }))
    };
  });
}

module.exports = { buildCashControl };
