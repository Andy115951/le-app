const { priceTriggerMatches, simulateFillSignal, stageFillWindows } = require("./top-up-review-stage-fill-signal");
const { RV_MENU } = require("./top-up-review-stage-fill-realized");

const EPS = 1e-8, MAX_REPLAYS = 50000;
const GATES = RV_MENU.filter(({ vxnGate, vxnLag }) => vxnGate === "high" && vxnLag === 1);
const parents = new Map(RV_MENU.filter(({ vxnGate }) => !vxnGate).map((rule) => [rule.id, rule]));
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

function* scheduleSubsets(dates, size, from = 0, chosen = []) {
  if (chosen.length === size) {
    yield new Set(chosen);
    return;
  }
  for (let j = from; j <= dates.length - (size - chosen.length); j++) {
    yield* scheduleSubsets(dates, size, j + 1, [...chosen, dates[j]]);
  }
}

function rankPlaceboForWindow({ span, baseline, receipts }, gate, premiumBps) {
  const parent = parents.get(gate.parent);
  const nominees = span.filter((row, i) => baseline[i] > 0 && priceTriggerMatches(parent.signal, row));
  const observation = (row) => (gate.rankSource === "realized" ? row.realizedRanks : row.vxnRanks)?.[gate.vxnLag];
  if (nominees.some((row) => !Number.isFinite(observation(row)))) return { status: "missing_rank" };
  const dates = nominees.map(({ date }) => date);
  const selected = nominees.filter((row) => observation(row) >= gate.rankThreshold).map(({ date }) => date);
  const score = (rule, planned) => simulateFillSignal(span, baseline, receipts, rule, premiumBps,
    planned ? (date) => planned.has(date) : null);
  const actual = score(gate);
  const forced = score(parent, new Set(selected));
  if (actual.unsettledCents !== forced.unsettledCents || actual.amounts.join() !== forced.amounts.join()) {
    throw new Error("The nominated dates must reconstruct the original rank-gated purchases");
  }
  if (actual.unsettledCents) return { status: "unsettled_rank_gate" };
  let total = 0, schedules = 0, unsettled = 0, atLeastAsGood = 0, max = -Infinity, min = Infinity;
  for (const choice of scheduleSubsets(dates, selected.length)) {
    if (++schedules > MAX_REPLAYS) throw new Error("Exact placebo schedule enumeration is too large");
    const { edgePercent } = score(parent, choice);
    if (edgePercent === null) {
      unsettled++;
      continue;
    }
    if (edgePercent >= actual.edgePercent - EPS) atLeastAsGood++;
    total += edgePercent;
    max = Math.max(max, edgePercent);
    min = Math.min(min, edgePercent);
  }
  if (unsettled) return { status: "unsettled_placebo_schedule", schedules, unsettled };
  if (!schedules || actual.edgePercent < min - EPS || actual.edgePercent > max + EPS) {
    throw new Error("A matched placebo must contain the rank-selected schedule");
  }
  const placeboMean = total / schedules;
  return { status: "matched", candidates: dates.length, nominations: selected.length, schedules, atLeastAsGood,
    actual: actual.edgePercent, placeboMean, placeboRangePercent: max - min, difference: actual.edgePercent - placeboMean };
}

function rankPlaceboPaths(rows, reviews, mark, lot, protocol, premiumBps) {
  return stageFillWindows(rows, reviews, mark, lot, protocol).map((window) => window ?
    Object.fromEntries(GATES.map((rule) => [rule.id, rankPlaceboForWindow(window, rule, premiumBps)])) : null);
}

function auditRankPlacebo(training, holdouts) {
  const panel = (rows) => Object.fromEntries(GATES.map(({ id, parent }) => {
    const matched = [], excluded = [];
    const other = GATES.find((rule) => rule.parent === parent && rule.id !== id).id;
    for (const { episode, rankPlacebos } of rows) {
      const supporting = rankPlacebos?.map((path) => path && [path[id], path[other]]);
      const failure = supporting?.flat().find((x) => x && x.status !== "matched");
      if (!supporting?.length || supporting.some((pair) => !pair || pair.some((x) => x.status !== "matched"))) {
        excluded.push({ episode, status: failure?.status ?? "baseline_unsettled_or_unmarked" });
        continue;
      }
      const paths = supporting.map(([entry]) => entry);
      matched.push({ episode, hasMultipleSchedules: paths.some(({ schedules }) => schedules > 1),
        hasDistinctPayoffs: paths.some(({ placeboRangePercent }) => placeboRangePercent > EPS), paths,
        weakestDifference: Math.min(...paths.map(({ difference }) => difference)) });
    }
    const differences = matched.map(({ weakestDifference }) => weakestDifference);
    const average = mean(differences);
    return [id, { matchedRounds: matched.length, roundsWithMultiplePlaceboSchedules: matched.filter((r) => r.hasMultipleSchedules).length,
      roundsWithDistinctPlaceboPayoffs: matched.filter((r) => r.hasDistinctPayoffs).length,
      weakestDifferencePercent: average, weakestDifferenceAfterBestRevertedPercent: differences.length ?
        average - Math.max(0, ...differences) / differences.length : null, matched, excluded }];
  }));
  return { scope: "exact_equal_nomination_count_placebo_within_cutoff_not_significance", publicationLag: 1,
    calibration: panel(training), holdouts: Object.fromEntries(Object.entries(holdouts).map(([id, rows]) => [id, panel(rows)])) };
}

module.exports = { rankPlaceboForWindow, rankPlaceboPaths, auditRankPlacebo };
