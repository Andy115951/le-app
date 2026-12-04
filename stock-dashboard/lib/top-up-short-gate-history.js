const { isDate } = require("./drawdown-vxn-study");
const { attachNormalizedDrop } = require("./top-up-normalized-signal");
const { evaluateShortWait } = require("./qdii-southern-post-drop-forward");
const { evaluateNormalizedHorizon, scheduleMonthlyExtra } = require("./qdii-southern-normalized-forward");

const EPS = 1e-8, NOMINATED = "candidate_for_independent_validation";
const monthIndex = (date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));

function followups(windows) {
  return windows.flatMap((first, i) => {
    if (first.status !== "mature" || !(first.edgeVsEarliestPercent > EPS)) return [];
    const next = windows.slice(i + 1).find((row) => row.from > first.mark);
    return [{ first: first.from, firstMark: first.mark, firstNominated: first.nominated,
      next: next?.from ?? null, nextStatus: next?.status ?? null,
      nextEdgeVsEarliestPercent: next?.edgeVsEarliestPercent ?? null, nextNominated: next?.nominated ?? null }];
  });
}

function summarize(windows, reps, targetEdge) {
  const settled = windows.filter(({ status }) => status === "mature");
  const best = settled.reduce((peak, row) => !peak || row.edgeVsEarliestPercent > peak.edgeVsEarliestPercent ? row : peak, null);
  const pairs = reps.filter(({ nextStatus }) => nextStatus === "mature");
  return {
    matureWindows: settled.length, unmatchedWindows: windows.filter(({ status }) => status === "unmatched_principal").length,
    positiveWindows: settled.filter(({ edgeVsEarliestPercent }) => edgeVsEarliestPercent > EPS).length,
    meetsEdgeTarget: settled.filter(({ edgeVsEarliestPercent }) => edgeVsEarliestPercent + EPS >= targetEdge).length,
    beatsFixed: settled.filter(({ edgeVsFixedPercent }) => edgeVsFixedPercent > EPS).length,
    nominations: settled.filter(({ nominated }) => nominated).length,
    best, positiveWithMatureFollowup: pairs.length,
    followupStillPositive: pairs.filter(({ nextEdgeVsEarliestPercent }) => nextEdgeVsEarliestPercent > EPS).length,
    nominationsWithMatureFollowup: pairs.filter(({ firstNominated }) => firstNominated).length,
    nominatedInBoth: pairs.filter(({ firstNominated, nextNominated }) => firstNominated && nextNominated).length
  };
}

function scoreWindows({ rows, from, model, protocol, normalized }) {
  const through = rows.at(-1).date;
  const first = Number(from.slice(0, 4)) + Number(!from.endsWith("-01-01"));
  const windows = [];
  for (let year = first; year <= Number(through.slice(0, 4)); year++) {
    const start = `${year}-01-01`, active = rows.filter(({ date }) => date >= start);
    const indexed = active.map((row, i) => ({ ...row, i,
      priorReturnPercent: row.previousReturnPercent,
      deposit: !i || monthIndex(row.date) !== monthIndex(active[i - 1].date) }));
    const days = normalized ? scheduleMonthlyExtra(indexed, start, protocol.fundingDayShanghai) : indexed;
    const scheduled = days.filter(({ deposit }) => deposit).slice(0, protocol.primaryMonths);
    if (scheduled.some((row, i) => monthIndex(row.scheduled ?? row.date) !== monthIndex(start) + i)) {
      throw new Error("Require all nominal funding months in historical short-gate replay");
    }
    const evaluate = normalized ? evaluateNormalizedHorizon : evaluateShortWait;
    const result = evaluate(days, protocol, model, protocol.primaryMonths);
    windows.push({ from: start, mark: result.markDate ?? null, status: result.status, fundedMonths: result.fundedMonths,
      triggeredMonths: result.triggeredFundingDates?.length ?? 0, triggerQuarters: result.triggerQuarters ?? null,
      edgeVsEarliestPercent: result.edgeVsEarliestPercent ?? null, edgeVsFixedPercent: result.edgeVsFixedPercent ?? null,
      edgeVsFrequencyMatchedPercent: result.edgeVsFrequencyMatchedPercent ?? null,
      nominated: result.review === NOMINATED });
  }
  // Take a deterministic disjoint sample in addition to the overlapping yearly starts.
  let previousMark = "";
  const disjoint = windows.filter((row) => {
    if (row.status !== "mature" || row.from <= previousMark) return false;
    previousMark = row.mark;
    return true;
  });
  const reps = followups(windows);
  return { summary: summarize(windows, reps, protocol.minRelativeEdgePercent),
    disjoint: summarize(disjoint, followups(disjoint), protocol.minRelativeEdgePercent),
    disjointStarts: disjoint.map(({ from }) => from), windows, followups: reps };
}

function auditShortGateHistory({ market, rows, from, model, postDrop, normalized }) {
  if (!isDate(from) || !Array.isArray(rows) || !rows.length || rows[0].date < from ||
      [postDrop, normalized].some(({ primaryMonths }) => primaryMonths !== 60)) {
    throw new Error("Require historical dealing inputs and the frozen 60-month short-wait horizons");
  }
  const labeled = attachNormalizedDrop(rows, market);
  return { scope: "historical_frozen_short_wait_gate_replay_not_forward_evidence",
    from, through: rows.at(-1).date,
    firstAfterDrop: scoreWindows({ rows: labeled, from, model, protocol: postDrop, normalized: false }),
    volatilityNormalized: scoreWindows({ rows: labeled, from, model, protocol: normalized, normalized: true }) };
}

module.exports = { auditShortGateHistory, followups };
