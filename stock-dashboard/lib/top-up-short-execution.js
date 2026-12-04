const { continuousReplayRows, configureCapacity } = require("./qdii-southern-terms-replay");
const { fillTrace } = require("./top-up-burst-study");
const { summarizeExecutionStability } = require("./top-up-execution-stability");
const { replayPayoffQueue } = require("./top-up-payoff-queue");
const { matchFirstFillChoices, summarizeFirstFillChoices } = require("./top-up-first-fill-choice");
const { buildExecutionSelector } = require("./top-up-execution-selector");
const { replayExecutionSelectorQueue } = require("./top-up-execution-selector-queue");
const { replayReviewEntries } = require("./top-up-review-entry");

const MAX_LAG = 5;
const LOTS = [4000, 80000];
const EPS = 1e-8;
const mean = (values) => values.length ? values.reduce((sum, val) => sum + val, 0) / values.length : null;

function priceCutoffLot(days, decide, protocol, { includeFrontier = false } = {}) {
  if (days.length !== protocol.waitSessions + 1 || days.length <= MAX_LAG + 1) throw new Error("Require a full shared mark after the cutoff scenarios");
  const buy = (offset, lag) => {
    if (!Number.isInteger(lag) || lag < 0 || lag > MAX_LAG) throw new Error("Unsupported timing release lag");
    const plan = days.slice(offset).map((row, i) => ({ ...row, i, deposit: i === 0 }));
    const trace = fillTrace(plan, protocol.budgetCents, protocol, [lag]);
    let cash = protocol.budgetCents;
    const cashDays = trace.amounts.slice(0, -1).reduce((sum, amount) => {
      cash -= amount;
      return sum + cash;
    }, offset * protocol.budgetCents) / protocol.budgetCents;
    return { invested: trace.invested, value: trace.markedFundCents, cashDays,
      fills: [...Array(offset).fill(0), ...trace.amounts] };
  };
  const timelyLag = decide(days.slice(0, MAX_LAG)), lateLag = decide(days.slice(1, MAX_LAG + 1));
  const timely = buy(0, 0), timed = buy(0, timelyLag), late = buy(1, 0), timedLate = buy(1, lateLag);
  if ([timely, timed, late, timedLate].some(({ invested }) => invested !== protocol.budgetCents)) return null;
  const move = (a, b) => (a.value - b.value) / timely.value * 100;
  const effects = { timelySignal: move(timed, timely), lateSignal: move(timedLate, late), missedCutoff: move(late, timely),
    missedCutoffWithSignal: move(timedLate, timed) };
  const interaction = effects.lateSignal - effects.timelySignal;
  if (Math.abs(interaction - (effects.missedCutoffWithSignal - effects.missedCutoff)) > EPS) {
    throw new Error("Cutoff and timing effects must reconcile to the same principal and mark");
  }
  const delta = (a, b) => a.cashDays - b.cashDays;
  const changed = (a, b) => a.fills.some((value, i) => value !== b.fills[i]);
  const result = { timelyLag, lateLag, timelySignalChangesFills: changed(timed, timely), cutoffChangesFills: changed(late, timely),
    effects: { ...effects, interaction }, cashDays: { timelySignal: delta(timed, timely), lateSignal: delta(timedLate, late),
      missedCutoff: delta(late, timely), missedCutoffWithSignal: delta(timedLate, timed) } };
  if (!includeFrontier) return result;
  const candidates = (offset, baseline, signal, lag) => Array.from({ length: MAX_LAG + 1 }, (_, i) =>
    i === 0 ? baseline : i === lag ? signal : buy(offset, i));
  const timelyOptions = candidates(0, timely, timed, timelyLag);
  const lateOptions = candidates(1, late, timedLate, lateLag);
  if ([...timelyOptions, ...lateOptions].some(({ invested }) => invested !== protocol.budgetCents)) {
    return { ...result, frontier: null };
  }
  const peak = (options) => options.reduce((best, row) => row.value > best.value ? row : best);
  const audit = (options, baseline, signal) => {
    const best = peak(options), bestOne = peak(options.slice(0, 2));
    const veto = peak([baseline, signal]);
    const gainFromPerfectVetoPoints = move(veto, signal);
    const gainFromOtherLagsAfterVetoPoints = move(best, veto);
    if (Math.abs(move(best, signal) - gainFromPerfectVetoPoints - gainFromOtherLagsAfterVetoPoints) > EPS) {
      throw new Error("The cutoff timing frontier must reconcile the veto and release-day opportunities");
    }
    return { signalVsEarliestPoints: move(signal, baseline), perfectVetoVsEarliestPoints: move(veto, baseline),
      perfectOneDayVsEarliestPoints: move(bestOne, baseline), perfectFiveDayVsEarliestPoints: move(best, baseline),
      gainFromPerfectVetoPoints, gainFromOtherLagsAfterVetoPoints };
  };
  const lateBest = peak(lateOptions);
  return { ...result, frontier: { timely: audit(timelyOptions, timely, timed), late: audit(lateOptions, late, timedLate),
    bestLateVsTimelyEarliestPoints: move(lateBest, timely),
    irrecoverableLateLoss: move(lateBest, timely) < -EPS } };
}

function summarizeFrontier(rows) {
  const priced = rows.filter(({ frontier }) => frontier);
  const exposures = ["timely", "late"];
  return { scope: "hindsight_equal_principal_single_lot_no_forecast", lots: priced.length,
    excludedForIncompleteLagOptions: rows.length - priced.length,
    ...Object.fromEntries(exposures.map((name) => [name, Object.fromEntries(Object.keys(priced[0]?.frontier[name] ?? {}).map((key) =>
      [key, mean(priced.map(({ frontier }) => frontier[name][key]))]))])),
    missesWithLowerEarliest: priced.filter(({ effects }) => effects.missedCutoff < -EPS).length,
    lateLossesEvenWithPerfectWait: priced.filter(({ frontier }) => frontier.irrecoverableLateLoss).length,
    meanPerfectLateVsTimelyEarliestPoints: mean(priced.map(({ frontier }) => frontier.bestLateVsTimelyEarliestPoints)),
    meanIrrecoverableLossOnAffectedLotsPoints: mean(priced.filter(({ frontier }) => frontier.irrecoverableLateLoss)
      .map(({ frontier }) => -frontier.bestLateVsTimelyEarliestPoints)) };
}

function summarize(rows, includeFrontier) {
  if (!rows.length) return { lots: 0, ...(includeFrontier ? { frontier: summarizeFrontier(rows) } : {}) };
  const difference = (group, key) => mean(rows.map((row) => row[group][key]));
  return { lots: rows.length, changedSignalLag: rows.filter((row) => row.timelyLag !== row.lateLag).length,
    timelySignalChangesFills: rows.filter((row) => row.timelySignalChangesFills).length,
    cutoffChangesFills: rows.filter((row) => row.cutoffChangesFills).length,
    effects: Object.fromEntries(Object.keys(rows[0].effects).map((key) => [key, {
      meanPoints: difference("effects", key), meanAbsolutePoints: mean(rows.map((row) => Math.abs(row.effects[key]))),
      cashDays: key === "interaction" ? null : difference("cashDays", key) }])),
    cutoffBiggerThanSignal: rows.filter(({ effects }) => Math.abs(effects.missedCutoff) > Math.abs(effects.timelySignal) + EPS).length,
    ...(includeFrontier ? { frontier: summarizeFrontier(rows) } : {}) };
}

function compareCutoffVariants(rows) {
  const average = (fn) => mean(rows.map(fn));
  const delta = ({ candidate, parent }) => candidate.effects.timelySignal - parent.effects.timelySignal;
  const changed = rows.filter(({ candidate, parent }) => candidate.timelyLag !== parent.timelyLag);
  const waits = rows.filter(({ candidate }) => candidate.timelyLag > 0);
  const edge = average(({ candidate }) => candidate.effects.timelySignal);
  return { lots: rows.length, timelyWaits: waits.length,
    timelyChangesToFills: rows.filter(({ candidate }) => candidate.timelySignalChangesFills).length,
    lateWaits: rows.filter(({ candidate }) => candidate.lateLag > 0).length,
    timelyVsEarliestPoints: edge,
    worstCancelOneTimelyWaitVsEarliestPoints: waits.length ?
      edge - Math.max(...waits.map(({ candidate }) => candidate.effects.timelySignal)) / rows.length : null,
    lateVsLateEarliestPointsOnTimelyBasis: average(({ candidate }) => candidate.effects.lateSignal),
    timelyVsDirectionPoints: average(delta), changedTimelyLagsFromDirection: changed.length,
    worstRevertOneTimelyToDirectionPoints: changed.length ? average(delta) - Math.max(...changed.map(delta)) / rows.length : null };
}

function replayShortExecution({ periods, market, nav, protocol, through, decide, includeFrontier = false, challengers = {}, includePayoffQueue = false,
  includeTailSensitivity = false, includeQueueFrontier = false, frontierDepthAt = null, includeFirstFillChoice = false, includeSelector = false,
  includeSelectorQueue = false, includeReviewEntry = false, includeReviewCutoff = false, reviewVxn = null, includeReviewPlacebo = false,
  includeReviewRisk = false, includeReviewNormalized = false, includeReviewJoint = false, includeReviewRoundLags = false,
  includeReviewRoundAccess = false, includeReviewNqBound = false,
  includeReviewContinuation = false }) {
  if (periods?.length !== 3 || periods.at(-1).through !== through || protocol?.waitSessions !== 22 || protocol.reservePercent !== 50) {
    throw new Error("Use the three reviewed Southern terms periods and the same half-lot day-22 research comparison");
  }
  const { rows } = continuousReplayRows(periods, protocol, market, nav);
  const announced = configureCapacity(rows, protocol, "announced");
  const uncapped = announced.map((row) => ({ ...row, headroom: Infinity }));
  const mature = rows.slice(0, -protocol.waitSessions), panels = {}, selectorPanels = {};
  const variants = Object.entries(challengers);
  const budgets = LOTS.map((budgetCents) => {
    const pricedChoices = includeFirstFillChoice || includeSelector || includeSelectorQueue ? matchFirstFillChoices({ dated: announced, unlimitedExtra: uncapped,
      protocol: { ...protocol, budgetCents } }) : null;
    let excluded = 0;
    const score = (array, i, policy = decide, frontier = includeFrontier) =>
      priceCutoffLot(array.slice(i, i + protocol.waitSessions + 1), policy, { ...protocol, budgetCents }, { includeFrontier: frontier });
    const eligible = mature.flatMap(({ date }, i) => {
      const dated = score(announced, i), unlimitedExtra = score(uncapped, i);
      if (!dated || !unlimitedExtra) { excluded++; return []; }
      return [{ date, i, dated, unlimitedExtra }];
    });
    const byBasis = (selection) => {
      const shared = includeFrontier && selection.map(({ dated, unlimitedExtra }) => dated.frontier && unlimitedExtra.frontier);
      return Object.fromEntries(["dated", "unlimitedExtra"].map((k) => [k, summarize(selection.map((row, i) =>
        includeFrontier && !shared[i] ? { ...row[k], frontier: null } : row[k]), includeFrontier)]));
    };
    const comparison = () => {
      const comparable = eligible.flatMap(({ date, i, dated, unlimitedExtra }) => {
        const arms = variants.map(([name, policy]) => [name, {
          dated: score(announced, i, policy, false), unlimitedExtra: score(uncapped, i, policy, false)
        }]);
        if (arms.some(([, arm]) => !arm.dated || !arm.unlimitedExtra)) return [];
        return [{ date, parents: { dated, unlimitedExtra }, arms: Object.fromEntries(arms) }];
      });
      panels[budgetCents] = comparable.map(({ date, parents, arms }) => ({ date,
        edges: Object.fromEntries(Object.entries({ direction: parents, ...arms }).flatMap(([key, bases]) =>
          Object.entries(bases).flatMap(([basis, { effects }]) => [
            [`${key}:${basis}:timely`, effects.timelySignal], [`${key}:${basis}:late`, effects.lateSignal]
          ]))) }));
      if (includeSelector || includeSelectorQueue) {
        const choices = new Map(pricedChoices.map(({ date, dated }) => [date, dated.policies]));
        selectorPanels[budgetCents] = comparable.filter(({ date }) => choices.has(date)).map(({ date, parents, arms }) => {
          const model = Object.entries({ direction: parents, ...arms });
          const fills = Object.entries(choices.get(date));
          return { date, edges: { ...Object.fromEntries(model.map(([key, { dated }]) => [key, dated.effects.timelySignal])),
            ...Object.fromEntries(fills.map(([key, { edgePoints }]) => [key, edgePoints])) },
          ...(includeSelectorQueue ? { lags: { ...Object.fromEntries(model.map(([key, { dated }]) => [key, dated.timelyLag])),
            ...Object.fromEntries(fills.map(([key, { lag }]) => [key, lag])) } } : {}) };
        });
      }
      const aggregate = (selection) => Object.fromEntries(variants.map(([name]) => [name,
        Object.fromEntries(["dated", "unlimitedExtra"].map((key) => [key, compareCutoffVariants(selection.map(({ parents, arms }) =>
          ({ parent: parents[key], candidate: arms[name][key] })))]))]));
      return { scope: "same_dates_full_principal_all_variants", excludedForUnequalDeployment: eligible.length - comparable.length,
        all: aggregate(comparable), byYear: Object.fromEntries([...new Set(comparable.map(({ date }) => date.slice(0, 4)))]
          .map((year) => [year, aggregate(comparable.filter(({ date }) => date.startsWith(year)))])) };
    };
    return { budgetCents, excludedForUnequalDeployment: excluded, all: byBasis(eligible), byYear: Object.fromEntries(
      [...new Set(eligible.map(({ date }) => date.slice(0, 4)))].map((year) => [year, byBasis(eligible.filter(({ date }) => date.startsWith(year)))])),
      ...(variants.length ? { policyComparison: comparison() } : {}),
      ...(includeFirstFillChoice ? { firstFillChoice: summarizeFirstFillChoices(pricedChoices, mature.length) } : {}) };
  });
  const selector = includeSelector || includeSelectorQueue ? buildExecutionSelector(mature.map(({ date }, i) =>
    ({ date, ready: rows[i + protocol.waitSessions + 2]?.date ?? null })), selectorPanels) : null;
  return { scope: "historical_announcement_model_alternative_arrivals_no_account_or_real_orders", from: rows[0].date, through,
    markAfterDealingDays: protocol.waitSessions, budgets,
    ...(selector ? { selector } : {}),
    ...(includeSelectorQueue ? { selectorQueue: replayExecutionSelectorQueue({ rows: announced, selector, panels: selectorPanels, protocol }) } : {}),
    ...(includeReviewEntry || includeReviewCutoff || reviewVxn || includeReviewPlacebo || includeReviewRisk ||
      includeReviewNormalized || includeReviewJoint || includeReviewRoundLags || includeReviewRoundAccess ||
      includeReviewNqBound || includeReviewContinuation ?
      { reviewEntry: replayReviewEntries({
      rows: announced, market, protocol, includeCutoff: includeReviewCutoff, vxn: reviewVxn, includePlacebo: includeReviewPlacebo,
      includeRisk: includeReviewRisk, includeNormalized: includeReviewNormalized, includeJoint: includeReviewJoint,
      includeRoundLags: includeReviewRoundLags, includeRoundAccess: includeReviewRoundAccess,
      includeNqBound: includeReviewNqBound, includeContinuation: includeReviewContinuation }) } : {}),
    ...(variants.length ? { stability: summarizeExecutionStability(mature.map(({ date }) => date), panels) } : {}),
    ...(includePayoffQueue ? { payoffQueue: replayPayoffQueue({ rows: announced, from: periods[0].from, protocol, sizes: LOTS,
      challengers, direction: decide, includeTailSensitivity, includeQueueFrontier, frontierDepthAt }) } : {}) };
}

module.exports = { priceCutoffLot, compareCutoffVariants, replayShortExecution };
