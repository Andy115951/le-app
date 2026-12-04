const { fillTrace } = require("./top-up-burst-study");
const { auditFillFriction } = require("./top-up-five-day-fill-friction");

const SPANS = [1, 3];
const EPS = 1e-8;

function summarize(scenarios, valueOf) {
  const ordered = scenarios.map(({ start, ...scenario }) => ({ start, value: valueOf(scenario) }))
    .sort((a, b) => a.value - b.value);
  return { positive: ordered.filter(({ value }) => value > EPS).length,
    negative: ordered.filter(({ value }) => value < -EPS).length,
    worst: ordered[0] ?? null, best: ordered.at(-1) ?? null };
}

function auditFiveDayAccessStress({ rows, deposits, endIndex, budgetCents, protocol, strategies }) {
  const input = { rows, deposits, endIndex, budgetCents, protocol };
  const normal = auditFillFriction({ ...input, strategies });
  if (normal.status !== "priced") return { status: normal.status };

  const startIndex = deposits[0].index, principal = deposits.length * budgetCents;
  const funded = new Set(deposits.map(({ index }) => index));
  const plan = rows.slice(startIndex, endIndex + 1).map((row, i) => ({ ...row, i, deposit: funded.has(row.index) }));
  const earliest = fillTrace(plan, budgetCents, protocol);
  const traces = [earliest, ...Object.values(strategies).map((lags) => fillTrace(plan, budgetCents, protocol, lags))];
  const edgeAt = (result) => result.edgeVsEarliest.find(({ bps }) => bps === 10).edgePercent;
  const keys = Object.keys(strategies);
  const normalTiming = Object.fromEntries(keys.map((key) => [key, edgeAt(normal.results[key])]));
  const pendingAt = (lags, start, i) => {
    const age = start + startIndex - deposits[i].index;
    return age >= 0 && age < lags[i];
  };
  const cancelPending = (lags, start) => lags.map((lag, i) => pendingAt(lags, start, i) ? start + startIndex - deposits[i].index : lag);

  return { status: "priced", normalTiming, bySpan: SPANS.map((span) => {
    const starts = plan.flatMap(({ headroom }, i) => i + span <= plan.length &&
      (traces.some(({ amounts }) => amounts.slice(i, i + span).some(Boolean)) ||
        headroom > 0 && Object.values(strategies).some((lags) => lags.some((_, j) => pendingAt(lags, i, j)))) ? [i] : []);
    const priced = [];
    for (const start of starts) {
      const masked = plan.map((day, i) => i >= start && i < start + span ? { ...day, headroom: 0 } : day);
      const accessBase = fillTrace(masked, budgetCents, protocol);
      if (accessBase.invested !== principal) continue;
      const stressedRows = [...rows.slice(0, startIndex), ...masked];
      const compared = auditFillFriction({ ...input, rows: stressedRows, strategies });
      if (compared.status !== "priced") continue;
      const relative = accessBase.markedFundCents / earliest.markedFundCents;
      const accessPercent = (relative - 1) * 100;
      // Trigger once, on the first otherwise-available modeled day. The guard never uses the outage length.
      const firstMiss = plan.findIndex(({ headroom }, i) => i >= start && i < start + span && headroom > 0);
      const guardedLags = Object.fromEntries(keys.map((key) => [key, cancelPending(strategies[key], firstMiss)]));
      const guarded = auditFillFriction({ ...input, rows: stressedRows, strategies: guardedLags });
      if (guarded.status !== "priced") continue;
      const timing = Object.fromEntries(keys.map((key) => {
        const pairedPercent = edgeAt(compared.results[key]);
        const guardedPercent = edgeAt(guarded.results[key]);
        return [key, { pairedPercent, totalPercent: accessPercent + relative * pairedPercent,
          guardedPercent, guardDeltaPoints: guardedPercent - pairedPercent }];
      }));
      priced.push({ start: plan[start].date, accessPercent, timing });
    }
    return { span, tested: starts.length, matched: priced.length, unmatched: starts.length - priced.length,
      accessOnly: summarize(priced, ({ accessPercent }) => accessPercent),
      timing: Object.fromEntries(keys.map((key) => [key, {
        vsSameAccess: summarize(priced, ({ timing }) => timing[key].pairedPercent),
        vsNormalEarliest: summarize(priced, ({ timing }) => timing[key].totalPercent),
        cancelPendingWait: summarize(priced, ({ timing }) => timing[key].guardedPercent),
        cancellationVsFixedPlan: summarize(priced, ({ timing }) => timing[key].guardDeltaPoints)
      }])) };
  }) };
}

module.exports = { auditFiveDayAccessStress };
