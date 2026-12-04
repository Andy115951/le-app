const { auditRobustCeiling, SPANS } = require("./top-up-five-day-robust-ceiling");
const { chronologicalDisjoint } = require("./top-up-relative-volatility-queue");

const FIVE_YEAR_START = "2016-01-01", MONTHS = 60, PAYDAYS = [1, 14, 28], EPS = 1e-8;

function sixtyMonthWindows(months, rows, cutoff) {
  return months.flatMap(({ start }, i) => {
    const last = months[i + MONTHS - 1];
    if (start < FIVE_YEAR_START || !last || !rows[last.markIndex]) return [];
    const mark = rows[last.markIndex].date;
    return [{ from: start, mark, endIndex: last.markIndex, i, beforeTransfer: mark < cutoff }];
  });
}

function auditSixtyMonthStudy({ rows, months, before, budgetCents, protocol, buildLags, revertOnce = [] }) {
  const windows = sixtyMonthWindows(months, rows, before);
  const disjoint = chronologicalDisjoint(windows);
  if (!windows.length) throw new Error("Need a complete 60-month Cathay test window");
  const initial = windows[0].i, funded = months.slice(initial);
  const plans = PAYDAYS.map((_, j) => {
    const deposits = funded.map((month) => month.deposits[j]);
    return { deposits, lags: buildLags(deposits) };
  });
  const audits = windows.map((window) => {
    const offset = window.i - initial;
    return { ...window, paydays: PAYDAYS.map((_, j) => {
      const { deposits, lags } = plans[j];
      const within = (a) => a.slice(offset, offset + MONTHS);
      return auditRobustCeiling({ rows, deposits: within(deposits), endIndex: window.endIndex, budgetCents, protocol },
        { onlyThreshold: !disjoint.includes(window), waitCaps: { tenWaits: 10 }, revertOnce,
          fixedPlans: Object.fromEntries(Object.entries(lags).map(([key, values]) => [key, within(values)])) });
    }) };
  });
  const group = (arr) => ({ windows: arr.length, bySpan: SPANS.map((span, i) => {
    const matched = arr.filter(({ paydays }) => paydays.every((a) => a[i].status === "local_outage_historical_ceiling"));
    const count = (f) => matched.filter(({ paydays }) => paydays.every((audit) => f(audit[i]))).length;
    const summarize = (key) => {
      const weakest = matched.map(({ paydays }) => Math.min(...paydays.map((audit) => audit[i].fixed[key].worstPercent)));
      return { beatsEarliestOnAllPaydays: count(({ fixed }) => fixed[key].worstPercent > EPS),
        meetsReferenceOnAllPaydays: count(({ fixed }) => fixed[key].worstPercent + EPS >= protocol.minRelativeEdgePercent),
        bestWeakestPaydayPercent: weakest.length ? Math.max(...weakest) : null,
        ...(revertOnce.includes(key) ? { beatsEarliestAfterReversionOnAllPaydays:
          count(({ fixed }) => fixed[key].worstAfterReversionPercent > EPS) } : {}) };
    };
    return { span, matched: matched.length, oracle: {
      tenWaits: count(({ menus }) => menus.tenWaits.meetsIllustrativeEdge),
      allMonths: count(({ menus }) => menus.allMonths.meetsIllustrativeEdge)
    }, fixed: Object.fromEntries(Object.keys(plans[0].lags).map((key) => [key, summarize(key)])) };
  }) });
  return { status: "chronological_historical_replay_not_forward_validation", monthsPerWindow: MONTHS, capacity: "modeled_cny_200",
    rolling: group(audits), beforeTransfer: group(audits.filter(({ beforeTransfer }) => beforeTransfer)),
    disjoint: group(audits.filter(({ i }) => disjoint.some((w) => w.i === i))),
    disjointWindows: audits.filter(({ i }) => disjoint.some((w) => w.i === i))
      .map(({ from, mark, beforeTransfer, paydays }) => ({ from, mark, beforeTransfer,
        paydays: Object.fromEntries(PAYDAYS.map((day, j) => [day, paydays[j]])) })) };
}

module.exports = { FIVE_YEAR_START, sixtyMonthWindows, auditSixtyMonthStudy };
