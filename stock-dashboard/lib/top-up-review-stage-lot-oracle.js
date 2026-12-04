const { stageFillWindows } = require("./top-up-review-stage-fill-signal");
const { bestDelayedFills } = require("./top-up-review-stage-delay-bound");
const { exactMissBudget } = require("./top-up-review-stage-cutoff-reliability");
const { traceReviewAccess } = require("./top-up-review-round-access");
const { costExposure, netEdge } = require("./top-up-joint-friction");
const { weakestWeighted } = require("./top-up-review-stage-unit-weight");
const { revalueOracleLane, summarizeOracleBasis } = require("./top-up-review-stage-oracle-basis");
const { auditSplitReliability } = require("./top-up-review-stage-split-reliability");
const { MOVES, auditStageFractionScreen } = require("./top-up-review-stage-fraction-screen");
const { DELAY_HORIZONS, summarizeDelayHorizon } = require("./top-up-review-stage-delay-horizon");
const { ADAPTIVE_RELEASES, traceAdaptiveRelease, auditAdaptiveRelease } = require("./top-up-review-stage-adaptive-release");
const { auditLearnedRelease } = require("./top-up-review-stage-learned-release");
const { costLanes, auditReleaseCosts } = require("./top-up-review-stage-release-costs");
const { auditExecutionEvidence } = require("./top-up-review-execution-evidence");

const LOCKED_ORACLE_RULES = ["all:rise2:90", "all:rise2:90:usdUp:21"];
const ORACLE = "oneSessionOracle", TIMELY = "splitOnlyTimelyReceipt", BLIND = "alwaysSplitReceipt", EPS = 1e-8;
const STAGE_RULES = { 15: "splitOnlyTimely15", 20: "splitOnlyTimely20" };
const total = (xs) => xs.reduce((sum, n) => sum + n, 0);

function maxFifoDelay(earliest, candidate) {
  if (earliest.length !== candidate.length || total(earliest) !== total(candidate)) {
    throw new Error("FIFO delay comparison needs the same dated principal");
  }
  let available = 0, filled = 0, needed = 0, next = 0, delay = 0;
  const prefix = candidate.map((amount, i) => {
    available += earliest[i];
    filled += amount;
    if (filled > available) throw new Error("A delay rule cannot advance the earliest purchased cents");
    return filled;
  });
  earliest.forEach((amount, i) => {
    if (!amount) return;
    needed += amount;
    while (prefix[next] < needed) next++;
    delay = Math.max(delay, next - i);
  });
  return delay;
}

function priceFills(span, earliest, candidate) {
  return costExposure(span.map(({ date, nav }, i) =>
    ({ date, nav, earliestCents: earliest[i], candidateCents: candidate[i] })));
}

function measureSplit(span, earliest, { amounts, invested }, premiumBps) {
  const principal = total(earliest);
  if (invested !== principal) return null;
  const { earliestUnits, candidateUnits, movedUnits } = priceFills(span, earliest, amounts);
  const movedCents = total(amounts.map((amount, i) => Math.max(0, amount - earliest[i])));
  return { edgePercent: netEdge(100 * (candidateUnits / earliestUnits - 1), movedUnits / earliestUnits, 0, premiumBps, 0),
    sameFills: movedCents === 0, movedPrincipalPercent: 100 * movedCents / principal,
    skippedFirstReceiptFill: earliest[0] > 0 && amounts[0] === 0 };
}

function traceTimelySplit({ span, receiptIndices }, originalDates, lot, protocol, splitEnabled = originalDates.map(() => true)) {
  if (splitEnabled.some((value) => typeof value !== "boolean")) throw new Error("Split mask must contain booleans");
  return traceTimelyFractions({ span, receiptIndices }, originalDates, lot, protocol, splitEnabled.map((on) => on ? 50 : 0));
}

function traceTimelyFractions({ span, receiptIndices }, originalDates, lot, protocol, percentages, days = 1) {
  if (receiptIndices.length !== originalDates.length || !receiptIndices.length || percentages.length !== receiptIndices.length) {
    throw new Error("Each actionable receipt needs its original dealing date");
  }
  const arrivals = receiptIndices.map((index) => ({ index }));
  const lags = arrivals.map(({ index }, i) => {
    const actual = span[index]?.date;
    if (!actual || !originalDates[i] || actual < originalDates[i]) {
      throw new Error("A receipt cannot be actionable before its original dealing date");
    }
    // A later receipt never changes a decision for an earlier one.
    return percentages[i] > 0 && actual === originalDates[i] ? days : 0;
  });
  return traceReviewAccess(span, arrivals, lot, protocol, lags, percentages);
}

function queueOpportunity({ span, baseline, receiptIndices }, lot, protocol, premiumBps, cappedOracle) {
  const arrivals = receiptIndices.map((index) => ({ index }));
  const principal = total(baseline);
  const uncapped = span.map((row) => ({ ...row, headroom: Infinity }));
  const immediate = traceReviewAccess(uncapped, arrivals, lot, protocol, arrivals.map(() => 0));
  const blind = (rows) => traceReviewAccess(rows, arrivals, lot, protocol, arrivals.map(() => 1), arrivals.map(() => 50));
  if (immediate.invested !== principal || principal !== arrivals.length * lot) {
    throw new Error("Queue contrast needs identical settled principal and original receipts");
  }
  const { earliestUnits: uncappedUnits, candidateUnits: cappedUnits } = priceFills(span, immediate.amounts, baseline);
  const meanLag = (amounts) => total(amounts.map((amount, i) => amount * i)) / principal;
  return { cappedUnits, uncappedUnits, forcedMeanDelay: meanLag(baseline) - meanLag(immediate.amounts),
    forcedMaxDelay: maxFifoDelay(immediate.amounts, baseline),
    quotaOnlyPercent: 100 * (cappedUnits / uncappedUnits - 1),
    cappedBlind: measureSplit(span, baseline, blind(span), premiumBps),
    uncappedBlind: measureSplit(span, immediate.amounts, blind(uncapped), premiumBps),
    cappedOracle, uncappedOracle: bestDelayedFills(uncapped, immediate.amounts, 1, premiumBps).edgePercent };
}

function summarizeQueueOpportunity(rounds) {
  const paths = rounds.flatMap(({ scored }) => scored.map(({ queue }) => queue));
  const measure = (field, weight) => {
    const lanes = rounds.map(({ scored }) => scored.map(({ queue }) =>
      ({ edge: field(queue), weight: queue[weight] })));
    if (!lanes.length || lanes.some((values) => values.some(({ edge }) => !Number.isFinite(edge)))) return null;
    const timely = lanes.map(([lane]) => lane);
    return { timelyPercent: total(timely.map(({ edge, weight }) => edge * weight)) / total(timely.map(({ weight }) => weight)),
      weakestPercent: weakestWeighted(lanes, false) };
  };
  const splitOutcomes = (key, weight) => {
    const values = paths.map((path) => path[key]);
    const settled = values.filter(Boolean);
    const signs = rounds.reduce((out, { scored }) => {
      const edges = scored.map(({ queue }) => queue[key]?.edgePercent);
      if (edges.some((edge) => !Number.isFinite(edge))) out.unsettled++;
      else {
        const weakest = Math.min(...edges);
        out[weakest > EPS ? "win" : weakest < -EPS ? "loss" : "tie"]++;
      }
      return out;
    }, { win: 0, loss: 0, tie: 0, unsettled: 0 });
    return { blindSameFills: settled.filter(({ sameFills }) => sameFills).length,
      blindChangedFills: settled.filter(({ sameFills }) => !sameFills).length,
      blindUnsettled: values.length - settled.length,
      blindSkippedFirstReceipt: settled.filter(({ skippedFirstReceiptFill }) => skippedFirstReceiptFill).length,
      maxBlindMovedPrincipalPercent: settled.length ? Math.max(...settled.map(({ movedPrincipalPercent }) => movedPrincipalPercent)) : null,
      weakestRoundSigns: signs, blind: measure((q) => q[key]?.edgePercent, weight) };
  };
  return { paths: paths.length,
    meanTimelyForcedDelay: rounds.length ? total(rounds.map(({ scored }) => scored[0].queue.forcedMeanDelay)) / rounds.length : null,
    maxForcedDelay: paths.length ? Math.max(...paths.map(({ forcedMaxDelay }) => forcedMaxDelay)) : null,
    quotaOnly: measure((q) => q.quotaOnlyPercent, "uncappedUnits"),
    capped: { ...splitOutcomes("cappedBlind", "cappedUnits"), oracle: measure((q) => q.cappedOracle, "cappedUnits") },
    uncapped: { ...splitOutcomes("uncappedBlind", "uncappedUnits"), oracle: measure((q) => q.uncappedOracle, "uncappedUnits") } };
}

function auditLotOracle(panels, lot, protocol, premiumBps, valuationBasis = null, includeFractionScreen = false,
  includeDelayHorizon = false, releaseCloses = null, learnedRelease = null, { includeMixtureInput = false } = {}) {
  const fractionPanels = {};
  const horizonPanels = {};
  const learnedPanels = {};
  const reports = Object.fromEntries(Object.entries(panels).map(([name, { rows, cases }]) => {
    const reprice = valuationBasis && name.endsWith("/index");
    const fractionPanel = includeFractionScreen && (name === "pre2015/index" ||
      name === "localOnly/pre2015/index" || /^(common|native)\/(?!index$)/.test(name));
    const hindsightHorizon = includeDelayHorizon && /^common\/(?!index$)/.test(name);
    const horizonPanel = includeDelayHorizon && (hindsightHorizon || ["pre2015/index", "localOnly/pre2015/index"].includes(name));
    const learnedPanel = learnedRelease?.status === "trained" && /^(common|native)\/(?!index$)/.test(name);
    const indices = new Map(rows.map(({ date }, i) => [date, i]));
    const copied = cases.flatMap((row) => {
      if (row.status !== "matched" || !row.fillSignalPaths?.every(Boolean)) return [];
      const reviews = row.entries.map((date, i) => ({ index: indices.get(date), level: row.stages[i] }));
      const windows = stageFillWindows(rows, reviews, indices.get(row.mark), lot, protocol);
      const scored = windows.map((window, i) => {
        const { span, baseline } = window;
        const path = row.fillSignalPaths[i];
        if (path.earliest.amounts.join() !== baseline.join()) throw new Error("Oracle must use the original earliest ledger");
        const { edgePercent } = bestDelayedFills(span, baseline, 1, premiumBps);
        const comparisons = Object.fromEntries(LOCKED_ORACLE_RULES.map((id) => {
          const candidate = path[id];
          if (!candidate || candidate.unsettledCents || !Number.isFinite(candidate.edgePercent)) return [id, { edge: null, delay: null }];
          const delay = maxFifoDelay(baseline, candidate.amounts);
          if (delay <= 1 && candidate.edgePercent > edgePercent + EPS) throw new Error("A feasible candidate cannot beat its exact oracle");
          return [id, { edge: candidate.edgePercent, delay }];
        }));
        const timingLedger = traceTimelySplit(window, row.entries, lot, protocol);
        const timelySplit = measureSplit(span, baseline, timingLedger, premiumBps);
        const stageSplits = Object.fromEntries(Object.entries(STAGE_RULES).map(([stage, id]) => {
          const trace = traceTimelySplit(window, row.entries, lot, protocol, row.stages.map((level) => level === Number(stage)));
          return [id, measureSplit(span, baseline, trace, premiumBps)];
        }));
        const fractionLanes = fractionPanel && Object.fromEntries(MOVES.map(({ id, p15, p20 }) => {
          const trace = traceTimelyFractions(window, row.entries, lot, protocol, row.stages.map((level) => level === 15 ? p15 : p20));
          return [id, measureSplit(span, baseline, trace, premiumBps)?.edgePercent];
        }));
        let previousBound = edgePercent;
        const horizonLanes = horizonPanel && Object.fromEntries(DELAY_HORIZONS.flatMap((days) => {
          const ledger = days === 1 ? timingLedger : traceTimelyFractions(window, row.entries, lot, protocol,
            row.entries.map(() => 50), days);
          const edge = days === 1 ? timelySplit : measureSplit(span, baseline, ledger, premiumBps);
          const fifo = edge ? maxFifoDelay(baseline, ledger.amounts) : null;
          const repriceRelease = (id, result, orders) => costLanes(id, result ? priceFills(span, baseline, orders) : null);
          const outcomes = [[`wait:${days}`, edge?.edgePercent], [`fifo:${days}`, fifo], [`moved:wait:${days}`, edge && !edge.sameFills],
            ...repriceRelease(`wait:${days}`, edge, ledger.amounts)];
          if (days === 5 && releaseCloses) for (const id of ADAPTIVE_RELEASES) {
            const candidate = traceAdaptiveRelease(window, row.entries, lot, protocol, releaseCloses, id);
            const result = measureSplit(span, baseline, candidate, premiumBps);
            const paired = result && edge;
            outcomes.push([id, result?.edgePercent], [`moved:${id}`, result && !result.sameFills],
              [`relative:${id}`, paired ? result.edgePercent - edge.edgePercent : null],
              [`release:${id}`, candidate.releasedEarly],
              [`changed:${id}`, Boolean(paired && candidate.amounts.some((value, j) => value !== ledger.amounts[j]))],
              ...repriceRelease(id, result, candidate.amounts));
          }
          if (hindsightHorizon) {
            const bound = days === 1 ? edgePercent : bestDelayedFills(span, baseline, days, premiumBps).edgePercent;
            if (bound < previousBound - EPS || (edge && fifo <= days && edge.edgePercent > bound + EPS)) {
              throw new Error("The wider horizon must contain feasible shorter schedules");
            }
            outcomes.push([`oracle:${days}`, bound]);
            previousBound = bound;
          }
          return outcomes;
        }));
        const learnedLanes = learnedPanel && Object.fromEntries(learnedRelease.ids.flatMap((id) => {
          const adaptive = learnedRelease.run(window, row.entries, lot, protocol, id, false);
          const frozen = learnedRelease.run(window, row.entries, lot, protocol, id, true);
          const held = learnedRelease.run(window, row.entries, lot, protocol, id, false, true);
          const heldFrozen = learnedRelease.run(window, row.entries, lot, protocol, id, true, true);
          const a = measureSplit(span, baseline, adaptive, premiumBps), b = measureSplit(span, baseline, frozen, premiumBps);
          const c = measureSplit(span, baseline, held, premiumBps), d = measureSplit(span, baseline, heldFrozen, premiumBps);
          const differs = (left, right) => left.amounts.some((amount, j) => amount !== right.amounts[j]);
          return [[id, a?.edgePercent], [`frozen:${id}`, b?.edgePercent],
            [`increment:${id}`, a && b ? a.edgePercent - b.edgePercent : null],
            [`changed:${id}`, Boolean(a && !a.sameFills)],
            [`updates:${id}`, Boolean(a && b && differs(adaptive, frozen))],
            [`held:${id}`, c?.edgePercent],
            [`heldVsOne:${id}`, c && timelySplit ? c.edgePercent - timelySplit.edgePercent : null],
            [`heldUpdates:${id}`, Boolean(c && d && differs(held, heldFrozen))],
            [`heldChanged:${id}`, Boolean(c && timelySplit && differs(held, timingLedger))]];
        }));
        return { edgePercent, comparisons, timelySplit, stageSplits,
          fractionLanes, horizonLanes, learnedLanes,
          queue: queueOpportunity(window, lot, protocol, premiumBps, edgePercent),
          ...(reprice ? { basis: revalueOracleLane(span, baseline, timingLedger, premiumBps, valuationBasis, edgePercent) } : {}) };
      });
      return [{ episode: row.episode, entries: row.entries, stages: row.stages, mark: row.mark,
        laneBaselineUnits: row.laneBaselineUnits.filter((_, i) => i % 2 === 0),
        lanes: scored.map(({ edgePercent, comparisons, timelySplit, stageSplits, queue }) => ({ [ORACLE]: edgePercent,
          [TIMELY]: timelySplit?.edgePercent, [BLIND]: queue.cappedBlind?.edgePercent,
          ...Object.fromEntries(Object.entries(stageSplits).map(([id, score]) => [id, score?.edgePercent])),
          ...Object.fromEntries(Object.entries(comparisons).map(([id, score]) => [id, score.edge])) })), scored }];
    });
    if (fractionPanel) fractionPanels[name] = copied.map(({ episode, entries, laneBaselineUnits, scored }) =>
      ({ episode, entries, laneBaselineUnits, lanes: scored.map(({ fractionLanes }) => fractionLanes) }));
    if (horizonPanel) horizonPanels[name] = copied.map(({ episode, entries, mark, laneBaselineUnits, scored }) =>
      ({ episode, entries, mark, laneBaselineUnits, lanes: scored.map(({ horizonLanes }) => horizonLanes) }));
    if (learnedPanel) learnedPanels[name] = copied.map(({ episode, entries, laneBaselineUnits, scored }) =>
      ({ episode, entries, laneBaselineUnits, lanes: scored.map(({ learnedLanes }) => learnedLanes) }));
    const budgets = (id) => Object.fromEntries([0, 1, 2].map((n) => [n, exactMissBudget(copied, id, n)]));
    const timelyPaths = copied.flatMap(({ scored }) => scored.map(({ timelySplit }) => timelySplit));
    return [name, { rounds: copied.length, matchedEpisodes: copied.map(({ episode }) => episode),
      excluded: cases.filter((row) => row.status !== "matched" || !row.fillSignalPaths?.every(Boolean))
        .map(({ episode, status }) => ({ episode, status: status === "matched" ? "unsettled_earliest" : status })),
      queueOpportunity: summarizeQueueOpportunity(copied),
      ...(reprice ? { valuationBasis: summarizeOracleBasis(copied) } : {}),
      timelyReceiptSplit: {
        paths: timelyPaths.length,
        changedPaths: timelyPaths.filter((path) => path && !path.sameFills).length,
        unsettledPaths: timelyPaths.filter((path) => !path).length,
        outcomes: budgets(TIMELY),
        alwaysSplitOutcomes: budgets(BLIND),
        reliability: auditSplitReliability(copied, TIMELY),
        byStage: Object.fromEntries(Object.entries(STAGE_RULES).map(([stage, id]) => {
          const paths = copied.flatMap(({ scored }) => scored.map(({ stageSplits }) => stageSplits[id]));
          return [stage, { originalReceipts: copied.filter(({ stages }) => stages.includes(Number(stage))).length,
            changedPaths: paths.filter((path) => path && !path.sameFills).length,
            unsettledPaths: paths.filter((path) => !path).length,
            outcomes: budgets(id), reliability: auditSplitReliability(copied, id) }];
        }))
      },
      oracle: budgets(ORACLE), locked: Object.fromEntries(LOCKED_ORACLE_RULES.map((id) => {
      const paths = copied.flatMap(({ scored }) => scored.map(({ comparisons }) => comparisons[id]));
      return [id, { paths: paths.length, pathsDelayedBeyondOne: paths.filter(({ delay }) => delay > 1).length,
        pathsUnsettled: paths.filter(({ delay }) => delay === null).length, outcomes: budgets(id) }];
    })) }];
  }));
  if (includeFractionScreen) reports.fractionScreen = auditStageFractionScreen(fractionPanels);
  if (includeDelayHorizon) reports.delayHorizon = summarizeDelayHorizon(horizonPanels);
  if (includeDelayHorizon && releaseCloses) reports.adaptiveRelease = auditAdaptiveRelease(horizonPanels);
  if (includeDelayHorizon && releaseCloses) reports.releaseCosts = auditReleaseCosts(horizonPanels);
  if (includeDelayHorizon && releaseCloses) reports.executionEvidence = auditExecutionEvidence(horizonPanels);
  if (includeMixtureInput && includeDelayHorizon && releaseCloses) {
    const rules = [...DELAY_HORIZONS.map((days) => `wait:${days}`), ...ADAPTIVE_RELEASES];
    reports.mixtureInput = Object.fromEntries(Object.entries(horizonPanels).map(([name, rounds]) => [name,
      rounds.map((round) => ({ ...round, lanes: round.lanes.map((lane) =>
        Object.fromEntries(rules.map((rule) => [rule, lane[rule] ?? null]))) }))]));
  }
  if (learnedRelease) reports.learnedRelease = learnedRelease.status === "trained"
    ? auditLearnedRelease(learnedPanels, learnedRelease) : learnedRelease;
  if (learnedRelease?.regimeTraining) {
    const regimeIds = learnedRelease.ids.filter((id) => id.startsWith("regime:"));
    const { reports: scores } = auditLearnedRelease(learnedPanels, learnedRelease, regimeIds);
    reports.conditionedRelease = { labelCeiling: learnedRelease.labelCeiling, training: learnedRelease.regimeTraining, reports: scores };
  }
  return reports;
}

module.exports = { LOCKED_ORACLE_RULES, maxFifoDelay, auditLotOracle, queueOpportunity, traceTimelySplit };
