const { priorDrawdowns } = require("./top-up-pullback-ladder");
const { scoreShallowOneHorizon } = require("./qdii-southern-shallow-one-forward");
const { isDate } = require("./drawdown-vxn-study");

const EPS = 1e-8;
const addMonth = (date, offset) => {
  const month = new Date(date);
  month.setUTCMonth(month.getUTCMonth() + offset);
  return month.toISOString().slice(0, 10);
};

function describeWindow(score, from, protocol) {
  const phases = protocol.paydays.map((day) => score.paydays[day]);
  const matched = phases.every(({ status }) => status === "mature");
  const pass = (fn) => matched && phases.every(fn);
  const checks = {
    matchedPrincipal: matched,
    positive: pass(({ versusEarliestPercent }) => versusEarliestPercent > EPS),
    clearsHurdle: pass(({ versusEarliestPercent }) => versusEarliestPercent + EPS >= protocol.minEdgePercent),
    beatsFixedWait: pass(({ versusBestFixedWaitPercent }) => versusBestFixedWaitPercent > EPS),
    beatsRotations: pass(({ versusBestRotationPercent }) => versusBestRotationPercent > EPS),
    survivesOneCancellation: pass(({ edgeWithoutBestWaitPercent }) => edgeWithoutBestWaitPercent > EPS),
    enoughDelayedTriggerQuarters: pass(({ earlyDelayedTriggerQuarters }) => earlyDelayedTriggerQuarters >= protocol.minimumDelayedTriggerQuarters)
  };
  const meetsFullGate = score.review === "candidate_for_independent_review";
  if (meetsFullGate !== (score.months === protocol.primaryMonths && Object.values(checks).every(Boolean))) {
    throw new Error("Historical diagnostics must agree with the frozen scorer");
  }
  return { from, mark: score.commonMark, checks, meetsFullGate, worstPaydayEdgePercent: matched ?
    Math.min(...phases.map(({ versusEarliestPercent }) => versusEarliestPercent)) : null, paydays: score.paydays };
}

function summarize(windows) {
  const keys = Object.keys(windows[0]?.checks ?? {});
  const best = windows.filter(({ worstPaydayEdgePercent }) => Number.isFinite(worstPaydayEdgePercent)).reduce((peak, row) =>
    !peak || row.worstPaydayEdgePercent > peak.worstPaydayEdgePercent ?
      { from: row.from, mark: row.mark, worstPaydayEdgePercent: row.worstPaydayEdgePercent } : peak, null);
  const positiveAfterOtherChecks = windows.filter(({ checks }) =>
    Object.entries(checks).every(([key, value]) => key === "clearsHurdle" || value));
  return { windows: windows.length, passCounts: Object.fromEntries(keys.map((key) =>
    [key, windows.filter(({ checks }) => checks[key]).length])),
    meetsFullGate: windows.filter(({ meetsFullGate }) => meetsFullGate).length,
    passesAllButHurdle: positiveAfterOtherChecks.length, overlappingPassClusters: overlapClusters(positiveAfterOtherChecks), best };
}

function overlapClusters(windows) {
  const clusters = [];
  for (const { from, mark } of windows) {
    const last = clusters.at(-1);
    if (last && from <= last.lastMark) {
      if (mark > last.lastMark) last.lastMark = mark;
      last.windows++;
    } else clusters.push({ from, lastMark: mark, windows: 1 });
  }
  return clusters;
}

function disjoint(windows) {
  let previousMark = "";
  return windows.filter(({ from, mark }) => {
    if (from <= previousMark) return false;
    previousMark = mark;
    return true;
  });
}

function auditShallowOneHistory({ rows, market, from, model, protocol, horizons = [protocol.primaryMonths] }) {
  if (protocol.id !== "qdii-southern-shallow-one-shadow-v1" || protocol.primaryMonths !== 60 ||
      !horizons.length || horizons.some((months) => !protocol.horizons.includes(months)) || !isDate(from) || !rows.length ||
      rows.some((row, i) => !isDate(row.date) || !(Number.isFinite(row.nav) && row.nav > 0) ||
        !(row.headroom === Infinity || Number.isSafeInteger(row.headroom) && row.headroom >= 0) ||
        !Number.isSafeInteger(row.minOrderCents) || row.minOrderCents < 1 ||
        (i && row.date <= rows[i - 1].date))) {
    throw new Error("Historical diagnostic needs the checked monthly calendar and frozen shallow-one settings");
  }
  const startMonth = addMonth(from.slice(0, 7) + "-01", Number(!from.endsWith("-01")));
  const depths = priorDrawdowns(rows, market);
  const priced = rows.map((row, i) => ({ ...row, depth: depths[i] }));
  const through = priced.at(-1).date;
  const represented = new Set(priced.map(({ date }) => date.slice(0, 7)));
  for (let date = startMonth; date <= through; date = addMonth(date, 1)) {
    if (!represented.has(date.slice(0, 7))) throw new Error("Historical dealing calendar omits a complete month");
  }
  if (priced.some(({ date, depth }) => date >= startMonth && !Number.isFinite(depth))) {
    throw new Error("Each replayed date needs the prior-close lookback");
  }
  return { scope: "retrospective_frozen_shallow_one_rules_no_forward_evidence", from: startMonth, through,
    horizons: horizons.map((months) => {
      const windows = [];
      let startIndex = 0;
      for (let start = startMonth; addMonth(start, months) <= through; start = addMonth(start, 1)) {
        while (priced[startIndex]?.date < start) startIndex++;
        const score = scoreShallowOneHorizon(priced.slice(startIndex), start, model, months);
        if (!score.commonMark) break;
        windows.push(describeWindow(score, start, protocol));
      }
      const january = windows.filter(({ from }) => from.endsWith("-01-01")), separate = disjoint(windows);
      return { months, rolling: summarize(windows), january: summarize(january), disjoint: summarize(separate),
        disjointStarts: separate.map(({ from }) => from), windows };
    }) };
}

module.exports = { auditShallowOneHistory, describeWindow, overlapClusters };
