const { isDate } = require("./drawdown-vxn-study");
const { priorDrawdowns } = require("./top-up-pullback-ladder");
const { evaluateHorizon } = require("./qdii-southern-pullback-forward");

const EPS = 1e-8;
const strict = (rows, mark) => Array.isArray(rows) && rows.length && rows.every((row, i) =>
  isDate(row.date) && Number.isFinite(row[mark]) && row[mark] > 0 && (!i || row.date > rows[i - 1].date));

function explainGate(report, level, protocol) {
  const phases = protocol.paydays.map((day) => report.paydays[day]);
  const values = phases.map((row) => row?.thresholds?.[level]);
  const stable = (test) => values.every((value) => value && test(value));
  const fullCapital = phases.every((row) => row?.status === "mature");
  const checks = {
    fullCapital,
    positiveAcrossPaydays: fullCapital && stable((r) => r.versusEarliestPercent > EPS),
    minEdge: fullCapital && stable((r) => r.versusEarliestPercent + EPS >= protocol.minEdgePercent),
    beatsFixed: fullCapital && stable((r) => r.versusFixedPercent > EPS),
    beatsBestNeutral: fullCapital && stable((r) => r.versusBestNeutralPercent > EPS),
    survivesSingleCancellation: fullCapital && stable((r) => r.worstSingleCancellationPercent > EPS),
    enoughQuarters: fullCapital && stable((r) => r.triggerQuarters >= protocol.minTriggerQuarters)
  };
  const meetsFrozenGate = report.candidates[level] === "candidate_for_independent_validation";
  const gateKeys = ["fullCapital", "minEdge", "beatsFixed", "beatsBestNeutral", "survivesSingleCancellation", "enoughQuarters"];
  if (report.months === protocol.primaryMonths && meetsFrozenGate !== gateKeys.every((key) => checks[key])) {
    throw new Error("Gate explanation no longer agrees with the frozen score");
  }
  return { checks, meetsFrozenGate, worstPaydayEdgePercent: fullCapital
    ? Math.min(...values.map((row) => row.versusEarliestPercent)) : null,
  edgesByPayday: Object.fromEntries(protocol.paydays.map((day, i) => [day, values[i]?.versusEarliestPercent ?? null])) };
}

function summarize(windows, levels) {
  const byLevel = (level) => {
    const results = windows.map(({ from, mark, thresholds }) => ({ from, mark, ...thresholds[level] }));
    const ordered = results.filter(({ worstPaydayEdgePercent }) => Number.isFinite(worstPaydayEdgePercent))
      .sort((a, b) => b.worstPaydayEdgePercent - a.worstPaydayEdgePercent || a.from.localeCompare(b.from));
    const best = ordered[0];
    return { matureWindows: results.length, settledWindows: ordered.length,
      passCounts: Object.fromEntries(Object.keys(results[0]?.checks ?? {}).map((key) => [key,
        results.filter(({ checks }) => checks[key]).length])),
      passFullGate: results.filter(({ meetsFrozenGate }) => meetsFrozenGate).length,
      bestOfWorstPayday: best ? { from: best.from, mark: best.mark, worstPaydayEdgePercent: best.worstPaydayEdgePercent } : null };
  };
  return Object.fromEntries(levels.map((level) => [level, byLevel(level)]));
}

function auditPullbackGateHistory({ market, rows, from, protocol, model }) {
  if (!isDate(from) || !strict(market, "adjustedClose") || !strict(rows, "nav") || protocol.primaryMonths !== 60 ||
      market.filter(({ date }) => date < from).length < protocol.lookback ||
      rows.some(({ date, headroom, minOrderCents }) => date < from || date > market.at(-1).date ||
        !(headroom === Infinity || Number.isSafeInteger(headroom) && headroom >= 0) ||
        !Number.isSafeInteger(minOrderCents) || minOrderCents < 1)) {
    throw new Error("Use checked historical valuation, capacity and lookback data with the frozen 60-month gate");
  }
  const depths = priorDrawdowns(rows, market);
  const days = rows.map((row, i) => ({ ...row, depth: depths[i] }));
  const through = days.at(-1).date;
  const firstYear = Number(from.slice(0, 4)) + Number(!from.endsWith("-01-01"));
  const pending = [];
  const windows = [];
  let row = 0;
  for (let year = firstYear; year <= Number(through.slice(0, 4)); year++) {
    const start = `${year}-01-01`;
    while (days[row]?.date < start) row++;
    const score = evaluateHorizon(days.slice(row), { ...protocol, start }, model, protocol.primaryMonths);
    if (score.maturity !== "ended") {
      pending.push({ from: start, minFundedMonths: Math.min(...protocol.paydays.map((day) => score.paydays[day].fundedMonths)),
        allFundedButAwaitingMark: score.allPhasesFunded });
      continue;
    }
    windows.push({ from: start, mark: score.mark,
      thresholds: Object.fromEntries(protocol.levels.map((level) => [level, explainGate(score, level, protocol)])) });
  }
  let mark = "";
  const disjoint = windows.filter((row) => {
    if (row.from <= mark) return false;
    mark = row.mark;
    return true;
  });
  return { scope: "retrospective_gate_diagnostic_not_forward_evidence", from, through,
    definedWindowMonths: protocol.primaryMonths, rolling: summarize(windows, protocol.levels),
    disjoint: summarize(disjoint, protocol.levels), disjointStarts: disjoint.map(({ from }) => from),
    earliestImmature: pending[0] ?? null, windows };
}

module.exports = { auditPullbackGateHistory, explainGate };
