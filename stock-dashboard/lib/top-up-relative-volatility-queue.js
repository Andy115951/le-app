const { matureQueuePlans } = require("./top-up-payoff-queue");
const { replaySouthernSharedQueue } = require("./qdii-southern-shared-queue");
const { relativeVolatilityRanks, HIGH } = require("./top-up-relative-volatility");
const { isolateBothLags, exactQuarterlyBound } = require("./top-up-relative-volatility-bound");

const PAYDAYS = [1, 14, 28], EPS = 1e-8;
const mean = (xs) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const quarter = (date) => date.slice(0, 4) + "-" + Math.floor((Number(date.slice(5, 7)) - 1) / 3);

function volatilityWaits(deposits, ranks, index) {
  const valid = (pair) => pair?.length === 2 && pair.every((v) => Number.isFinite(v) && v >= 0 && v <= 100);
  const covered = deposits.map(({ date }) => valid(ranks.raw.get(date)) && valid(ranks.relative.get(date)));
  const lags = (kind) => deposits.map(({ date }, i) => Number(covered[i] && ranks[kind].get(date)[index] >= HIGH));
  return { covered, raw: lags("raw"), relative: lags("relative") };
}

function quarterRotations(deposits, covered, lags) {
  const groups = new Map();
  deposits.forEach(({ date }, i) => {
    if (!covered[i]) return;
    const key = quarter(date);
    const cell = groups.get(key) ?? [];
    cell.push(i);
    groups.set(key, cell);
  });
  const signature = (a) => a.join(",");
  const seen = new Set([signature(lags)]);
  return [1, 2].flatMap((shift) => {
    const result = lags.slice();
    for (const slots of groups.values()) {
      slots.forEach((i, j) => { result[i] = lags[slots[(j + shift) % slots.length]]; });
    }
    const key = signature(result);
    if (seen.has(key)) return [];
    seen.add(key);
    return [result];
  });
}

function scoreLane({ block, dayIndex, rows, ranks, budgetCents, protocol, trackIsolation = true, includeExactBound = false,
  waitDays = 1 }) {
  const deposits = block.map(({ deposits }) => deposits[dayIndex]);
  if (new Set(deposits.map(({ index }) => index)).size !== deposits.length) throw new Error("Require distinct monthly funding dates");
  const end = block.at(-1).markIndex;
  const separated = includeExactBound ? isolateBothLags({ rows, deposits, end, budgetCents, protocol, waitDays }) : null;
  const price = (lagIndex) => {
    const { covered, raw, relative } = volatilityWaits(deposits, ranks, lagIndex);
    const lags = { earliest: deposits.map(() => 0), fixedOne: deposits.map(() => 1), raw, relative };
    if (waitDays !== 1) lags.fixedSameLength = deposits.map(() => waitDays);
    const controls = quarterRotations(deposits, covered, relative);
    controls.forEach((delay, i) => { lags["quarterRotation" + (i + 1)] = delay; });
    const comparisons = [["relative", "earliest"], ["relative", "raw"], ["relative", "fixedOne"]];
    if (waitDays !== 1) comparisons.push(["relative", "fixedSameLength"]);
    const run = replaySouthernSharedQueue({ rows: rows.slice(0, end + 1), deposits, budgetCents, protocol,
      policies: Object.keys(lags), resolveLag: (key, i) => lags[key][i] *
        (key === "raw" || key === "relative" || key.startsWith("quarterRotation") ? waitDays : 1),
      trackIsolation, comparePairs: comparisons });
    const edge = (key) => run.policies[key].queuedEdgePercent;
    const relativeEdge = edge("relative");
    const rotationEdge = controls.length && run.fullyMatched ? Math.max(...controls.map((_, i) => edge("quarterRotation" + (i + 1)))) : null;
    return { fullyMatched: run.fullyMatched, coveredLots: covered.filter(Boolean).length, principalCents: run.principalCents,
      relativeWaits: relative.filter(Boolean).length, rawWaits: raw.filter(Boolean).length, distinctRotations: controls.length,
      changedFillDaysVsEarliest: run.fillComparisons[0].changedFillDays,
      versusEarliestPercent: relativeEdge, rawEdgePercent: edge("raw"), fixedOneEdgePercent: edge("fixedOne"),
      isolatedEdgePercent: run.policies.relative.isolatedEdgePercent,
      versusRawPoints: run.fillComparisons[1].terminalDifferencePoints, versusFixedOnePoints: run.fillComparisons[2].terminalDifferencePoints,
      versusBestQuarterRotationPoints: rotationEdge === null ? null : relativeEdge - rotationEdge,
      ...(waitDays !== 1 ? { fixedSameLengthEdgePercent: edge("fixedSameLength"),
        versusFixedSameLengthPoints: run.fillComparisons[3].terminalDifferencePoints } : {}),
      ...(separated ? { exactBound: exactQuarterlyBound(separated, covered, relative,
        run.policies.earliest.queuedValueCents, run.policies.relative.queuedValueCents) } : {}) };
  };
  return { conservativeLag1: price(0), sensitivityLag0: price(1) };
}

function summarize(windows, key, hurdlePercent, includeExactBound, waitDays) {
  const phases = (row) => Object.values(row.paydays).map((lane) => lane[key]);
  const matched = windows.filter((row) => phases(row).every((r) => r.fullyMatched));
  const worst = matched.map((row) => Math.min(...phases(row).map((r) => r.versusEarliestPercent)));
  const win = (field) => matched.filter((row) => phases(row).every((r) => Number.isFinite(r[field]) && r[field] > EPS)).length;
  const priced = includeExactBound ? matched.filter((row) => phases(row).every((r) => r.exactBound.status === "exact_conditional_hindsight")) : null;
  const bound = (field) => priced.map((row) => Math.min(...phases(row).map((r) => r.exactBound[field])));
  const ceiling = (field) => {
    const values = bound(field);
    return { bestWeakestPhasePercent: values.length ? Math.max(...values) : null,
      allPhasesMeetHurdle: values.filter((edge) => edge + EPS >= hurdlePercent).length };
  };
  return { windows: windows.length, matched: matched.length,
    completePairedCoverage: matched.filter((row) => phases(row).every(({ coveredLots }) => coveredLots === row.months)).length,
    allPhasesAheadOfEarliest: win("versusEarliestPercent"), allPhasesAheadOfRaw: win("versusRawPoints"),
    allPhasesAheadOfFixedOne: win("versusFixedOnePoints"), allPhasesAheadOfBestRotation: win("versusBestQuarterRotationPoints"),
    allPhasesMeetHurdle: worst.filter((edge) => edge + EPS >= hurdlePercent).length,
    meanWeakestPhasePercent: mean(worst), bestWeakestPhasePercent: worst.length ? Math.max(...worst) : null,
    ...(waitDays !== 1 ? { allPhasesAheadOfFixedSameLength: win("versusFixedSameLengthPoints") } : {}),
    ...(priced ? { exactBound: { fullyPricedWindows: priced.length, countMatched: ceiling("upperPercent"),
      anyFrequency: ceiling("upperWithAnyFrequencyPercent") } } : {}) };
}

function chronologicalDisjoint(windows) {
  let last = "";
  return windows.filter(({ from, mark }) => {
    if (from <= last) return false;
    last = mark;
    return true;
  });
}

function auditRelativeVolatilityQueue({ rows, market, from, through, vxn, vix, protocol, budgets = [4000, 80000],
  horizons = [12, 24], includeFull = true, priorHistoryCutoff = null, capacityBasis = "southern_announced",
  includeExactBound = false, waitDays = 1 }) {
  if (protocol.reservePercent !== 50 || protocol.waitSessions !== 22 || rows.at(-1)?.date !== through ||
      budgets.some((v) => !Number.isSafeInteger(v) || v <= 0) || !Number.isFinite(protocol.minRelativeEdgePercent) ||
      protocol.minRelativeEdgePercent <= 0 || horizons.some((months) => ![12, 24, 60].includes(months)) ||
      ![1, 3, 5].includes(waitDays) ||
      !["southern_announced", "cathay_modeled_cny_200", "cathay_uncapped"].includes(capacityBasis)) {
    throw new Error("Use the original half-lot policy, 22-session maturity and an explicit capacity basis");
  }
  const ranks = relativeVolatilityRanks(rows, market, vxn, vix, through);
  const months = matureQueuePlans(rows, from, protocol.waitSessions);
  const summary = (group) => Object.fromEntries(["conservativeLag1", "sensitivityLag0"].map((key) =>
    [key, summarize(group, key, protocol.minRelativeEdgePercent, includeExactBound, waitDays)]));
  return { scope: "historical_fixed_relative_volatility_shared_capacity_no_forward_samples", from, through,
    capacityBasis, highPercentile: HIGH, hurdlePercent: protocol.minRelativeEdgePercent,
    ...(waitDays !== 1 ? { waitDays } : {}),
    outcomes: budgets.map((budgetCents) => {
      const price = (block) => ({ from: block[0].start, mark: rows[block.at(-1).markIndex].date, months: block.length,
        paydays: Object.fromEntries(PAYDAYS.map((day, dayIndex) => [day, scoreLane({
          block, dayIndex, rows, ranks, budgetCents, protocol, includeExactBound, waitDays, trackIsolation: capacityBasis === "southern_announced"
        })])) });
      const windows = horizons.map((length) => {
        const priced = months.flatMap((_, i) => i + length <= months.length ? [price(months.slice(i, i + length))] : []);
        const nonoverlapping = chronologicalDisjoint(priced);
        const preceding = priorHistoryCutoff ? priced.filter(({ mark }) => mark < priorHistoryCutoff) : null;
        return { months: length, rolling: summary(priced), nonoverlapping: summary(nonoverlapping),
          nonoverlappingStarts: nonoverlapping.map(({ from }) => from),
          ...(preceding ? { priorHistory: { exclusiveCutoff: priorHistoryCutoff, rolling: summary(preceding),
            nonoverlapping: summary(chronologicalDisjoint(preceding)) } } : {}), windows: priced };
      });
      return { budgetCents, full: includeFull && months.length ? price(months) : null, windows };
    }) };
}

module.exports = { auditRelativeVolatilityQueue, volatilityWaits, quarterRotations, scoreLane, chronologicalDisjoint };
