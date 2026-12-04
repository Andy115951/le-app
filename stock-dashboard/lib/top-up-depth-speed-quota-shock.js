const { hypotheticalHeadroom } = require("./top-up-capacity-training-labels");
const { configureCapacity } = require("./qdii-southern-terms-replay");
const { prepareQueueRounds, preparePath, queueScore } = require("./qdii-review-delay-queue-walk");
const { lockedSpeedAllocation, selectEpisodeWeights } = require("./top-up-depth-speed-execution");
const { reviewCalendarFlags, calendarMergeVeto } = require("./top-up-review-calendar-merge");
const { createEpisodeAge } = require("./top-up-depth-speed-profiles");
const { firstReviewSignals } = require("./top-up-trend-study");
const { auditWaitScales, combineWaitScales, POLICIES } = require("./top-up-depth-speed-quota-frontier");
const { combineQuotaReliability, HURDLES_BPS } = require("./top-up-depth-speed-quota-reliability");
const { assessNavBands } = require("./top-up-depth-speed-nav-band");

const CAP = 20000;
const EPS = 1e-8;
const SETTINGS = [30000, 80000].flatMap((lotCents) => [10000, 5000].flatMap((reducedCents) =>
  [5, null].map((durationSessions) => ({ lotCents, reducedCents, durationSessions }))));
const total = (rows) => rows.reduce((sum, n) => sum + n, 0);

function applyQuotaShock(plan, protocol, start, stop, reducedCents) {
  if (!Number.isSafeInteger(reducedCents) || reducedCents <= 0 || reducedCents >= CAP ||
      !Number.isInteger(start) || !Number.isInteger(stop) || start < 0 || stop <= start || stop > plan.length) {
    throw new Error("A hypothetical quota cut must lower capacity on a bounded set of dealing days");
  }
  return configureCapacity(plan.map((row, i) => i >= start && i < stop
    ? { ...row, grossCents: reducedCents, quotaBelowReference: true } : row), protocol, "announced");
}

function stressOneShock(name, byRound, restore) {
  const baseline = byRound.map(({ regular }) => regular);
  const normal = queueScore(name, baseline, restore);
  const nominal = { lowerPercent: normal?.lowerPercent ?? null, restoredRound: normal?.restoredRound ?? null, shock: null };
  let weakest = nominal, unpaired = normal ? 0 : 1;
  for (const [i, { shocks, episode }] of byRound.entries()) {
    for (const { paths, start, stop } of shocks) {
      const rows = baseline.slice();
      rows[i] = paths;
      const score = queueScore(name, rows, restore);
      if (!score) { unpaired++; continue; }
      if (weakest.lowerPercent === null || score.lowerPercent < weakest.lowerPercent - EPS) {
        weakest = { lowerPercent: score.lowerPercent, restoredRound: score.restoredRound, shock: { episode, start, stop } };
      }
    }
  }
  return { nominal, weakestMatched: weakest, unpaired, allScenariosComparable: unpaired === 0 };
}

function compareAtSameShock(rounds) {
  const summary = { helps: 0, hurts: 0, unchanged: 0, unpaired: 0 };
  for (const { shocks } of rounds) for (const { locked, responsive } of shocks) {
    if (!locked || !responsive) { summary.unpaired++; continue; }
    const a = locked.timely, b = responsive.timely;
    if (a.units !== b.units) throw new Error("The two rules must use the same cutoff and capacity path");
    const diff = (b.gain - a.gain) / a.units;
    summary[diff > EPS ? "helps" : diff < -EPS ? "hurts" : "unchanged"]++;
  }
  return summary;
}

function prepareQuotaShockPanel({ panel: { rows, cases }, name, lotCents, reducedCents, durationSessions, protocol,
  speed, age, allocation, signals, extraSessions = 0, recoverAfterOriginalMark = false }) {
  const plan = hypotheticalHeadroom(rows.map((row) => ({ ...row, minOrderCents: 100 })), protocol, CAP);
  const flags = reviewCalendarFlags(rows, signals);
  const index = new Map(rows.map(({ date }, i) => [date, i]));
  const price = (dealing, round) => prepareQueueRounds({ [name]: { rows: dealing, cases: [round] } },
    CAP, lotCents, protocol, { preconfigured: true })[name][0];
  return cases.filter(({ status }) => status === "matched").map((round) => {
    const { episode, entries, mark } = round;
    const base = selectEpisodeWeights(round, age, speed.groupsInWeightOrder, allocation);
    const { weights } = calendarMergeVeto(round, base, flags);
    const markIndex = index.get(mark);
    const replayIndex = markIndex + extraSessions;
    if (!rows[replayIndex]) throw new Error("Settlement tail extends beyond available fund prices");
    if (extraSessions && cases.some((next) => next.episode !== episode && next.entries[0] > entries[0] &&
        next.entries[0] <= rows[replayIndex].date)) {
      throw new Error("Extended settlement must not cross another review episode");
    }
    const replayRound = extraSessions ? { ...round, mark: rows[replayIndex].date } : round;
    const normal = price(plan, replayRound);
    const first = index.get(entries[0]), last = index.get(entries.at(-1));
    const shocks = Array.from({ length: Math.min(last + 6, markIndex - 1) - first + 1 }, (_, i) => {
      const start = first + i;
      const cutThrough = recoverAfterOriginalMark ? markIndex : replayIndex;
      const stop = Math.min(cutThrough + 1, durationSessions === null ? Infinity : start + durationSessions);
      const cut = price(applyQuotaShock(plan, protocol, start, stop, reducedCents), replayRound);
      return { start: rows[start].date, stop: rows[stop - 1].date, cut };
    });
    return { episode, weights, normal, shocks };
  });
}

function earliestSettled(shock) {
  return shock.cut.lanes.every(({ baseline, principal }) => total(baseline) === principal);
}

function quantifyAddedStress(original, extended) {
  const differences = extended.map(({ id, shockRestored }, i) => {
    const prior = original[i];
    if (id !== prior?.id || Number.isFinite(shockRestored) && Number.isFinite(prior.shockRestored) &&
        shockRestored > prior.shockRestored + EPS) {
      throw new Error("Adding stress paths cannot improve the weakest matched result");
    }
    return Number.isFinite(shockRestored) && Number.isFinite(prior.shockRestored) ? shockRestored - prior.shockRestored : null;
  }).filter(Number.isFinite);
  return { weakerPolicies: differences.filter((delta) => delta < -EPS).length, largestLossOfEdgePoints: -Math.min(0, ...differences) };
}

function auditSettlementTail(panels, inputs) {
  const lotCents = 80000, reducedCents = 5000, extraSessions = 22;
  const panelsResults = Object.fromEntries(Object.entries(panels).map(([name, panel]) => {
    const shared = { ...inputs, name, panel, lotCents, reducedCents, durationSessions: null };
    const original = prepareQuotaShockPanel(shared);
    const scoredOriginal = auditWaitScales(name, original, lotCents, inputs.speed.missRateCap, stressOneShock);
    const modes = { recoverAfterOriginalMark: true, persistThroughExtendedMark: false };
    const extended = Object.fromEntries(Object.entries(modes).map(([key, recoverAfterOriginalMark]) => {
      const long = prepareQuotaShockPanel({ ...shared, extraSessions, recoverAfterOriginalMark });
      const roster = (rows) => JSON.stringify(rows.map(({ episode, shocks }) => [episode, shocks.map(({ start }) => start)]));
      if (roster(original) !== roster(long)) throw new Error("Settlement tails cannot change the fund shock roster");
      for (const [i, row] of original.entries()) for (const [j, prior] of row.shocks.entries()) {
        const longer = long[i].shocks[j].cut.lanes;
        if (prior.cut.lanes.some(({ baseline, span }, k) =>
          JSON.stringify([baseline, span]) !== JSON.stringify([longer[k].baseline.slice(0, baseline.length), longer[k].span.slice(0, span.length)]))) {
          throw new Error("The extended replay changed an original quota or fill before the mark");
        }
      }
      const sameUniverse = long.map((row, i) => ({ ...row, shocks: row.shocks.filter((_, j) => earliestSettled(original[i].shocks[j])) }));
      const rescored = auditWaitScales(name, sameUniverse, lotCents, inputs.speed.missRateCap, stressOneShock);
      if (JSON.stringify(rescored.rows) !== JSON.stringify(scoredOriginal.rows)) {
        throw new Error("Previously paired orders did not reproduce after extending the mark");
      }
      const restoredScenarios = long.reduce((sum, { shocks }, i) => sum + shocks.filter((shock, j) =>
        earliestSettled(shock) && !earliestSettled(original[i].shocks[j])).length, 0);
      return [key, { ...auditWaitScales(name, long, lotCents, inputs.speed.missRateCap, stressOneShock), restoredScenarios }];
    }));
    return [name, { original: scoredOriginal, ...extended }];
  }));
  const joint = Object.fromEntries(Object.keys(Object.values(panelsResults)[0]).map((mode) => [mode,
    combineWaitScales(Object.values(panelsResults).map((panel) => panel[mode].rows))]));
  return { scope: "settlement_tail_same_orders_and_shocks_no_rule_refit", through: inputs.speed.through,
    lotCents, reducedCents, extraSessions, policyCount: POLICIES.length, panels: panelsResults, joint,
    addition: Object.fromEntries(Object.entries(joint).filter(([mode]) => mode !== "original")
      .map(([mode, { rows }]) => [mode, quantifyAddedStress(joint.original.rows, rows)])) };
}

function auditZeroFriction(panels, inputs) {
  const extended = SETTINGS.flatMap((setting) =>
    setting.lotCents === 80000 && setting.reducedCents === 5000 && setting.durationSessions === null ?
      [true, false].map((recoverAfterOriginalMark) => ({ ...setting, extraSessions: 22, recoverAfterOriginalMark })) : [setting]);
  const groups = extended.map((setting) => ({
    setting,
    panels: Object.fromEntries(Object.entries(panels).map(([name, panel]) =>
      [name, prepareQuotaShockPanel({ ...inputs, name, panel, ...setting })]))
  }));
  const trials = [0, 5, 10, 25].map((premiumBps) => {
    const scenarios = groups.map(({ setting, panels: byName }) => {
      const outcomes = Object.entries(byName).map(([name, prepared]) => {
        const result = auditWaitScales(name, prepared, setting.lotCents, inputs.speed.missRateCap, stressOneShock, false, premiumBps);
        if (result.excludedByEarliest) throw new Error("Friction comparisons require every earliest arm to fully settle");
        return result.rows;
      });
      return { ...setting, ...combineWaitScales(outcomes) };
    });
    return { premiumBps, scenarios,
      byLot: Object.fromEntries([30000, 80000].map((lot) => [lot,
        combineWaitScales(scenarios.filter(({ lotCents }) => lotCents === lot).map(({ rows }) => rows))])),
      joint: combineWaitScales(scenarios.map(({ rows }) => rows)) };
  });
  for (const { premiumBps, scenarios } of trials.slice(1)) {
    for (const [i, scenario] of scenarios.entries()) for (const [j, row] of scenario.rows.entries()) {
      const gross = trials[0].scenarios[i].rows[j];
      if (row.id !== gross.id || ["nominal", "nominalRestored", "shock", "shockRestored"].some((key) =>
        Number.isFinite(row[key]) !== Number.isFinite(gross[key]) ||
        Number.isFinite(row[key]) && row[key] > gross[key] + EPS)) {
        throw new Error("Changing only the timing premium cannot improve shares or change settlement");
      }
    }
  }
  return { scope: "same_paired_orders_repriced_with_hypothetical_timing_premium_not_real_fees",
    through: inputs.speed.through, policyCount: POLICIES.length, baselineCapCents: CAP, trials };
}

function auditSpeedQuotaShock({ speed, panels, market, protocol, frontier = false, reliability = false, settlement = false,
  friction = false, navBand = false }) {
  const age = createEpisodeAge(market);
  const allocation = lockedSpeedAllocation(speed);
  const signals = firstReviewSignals(market.filter(({ date }) => date <= speed.through), "history")
    .filter(({ date }) => date >= "2015-01-01");
  const inputs = { protocol, speed, age, allocation, signals };
  if (settlement) return auditSettlementTail(panels, inputs);
  if (friction) return auditZeroFriction(panels, inputs);
  if (navBand) {
    const lotCents = 30000;
    const prepared = Object.fromEntries(SETTINGS.filter((setting) => setting.lotCents === lotCents)
      .flatMap((setting) => Object.entries(panels).map(([name, panel]) => [`${setting.reducedCents}/${setting.durationSessions}/${name}`,
        prepareQuotaShockPanel({ ...inputs, name, panel, ...setting })])));
    return { scope: "retrospective_shared_daily_nav_tolerance_zero_premium_not_a_price_error_or_probability",
      through: speed.through, lotCents, panelScenarios: Object.keys(prepared).length,
      ...assessNavBands(prepared, lotCents, speed.missRateCap) };
  }
  const trials = SETTINGS.map(({ lotCents, reducedCents, durationSessions }) => {
    const outcomes = Object.fromEntries(Object.entries(panels).map(([name, panel]) => {
      const prepared = prepareQuotaShockPanel({ ...inputs, name, panel, lotCents, reducedCents, durationSessions });
      if (frontier || reliability) return [name, auditWaitScales(name, prepared, lotCents, speed.missRateCap, stressOneShock, reliability)];
      const priced = prepared.map(({ episode, weights, normal, shocks }) => ({
        episode, regular: preparePath(normal, lotCents, weights),
        shocks: shocks.map(({ start, stop, cut }) => ({ start, stop,
            earliestShortCents: Math.max(...cut.lanes.map(({ principal, baseline }) => principal - total(baseline))),
            locked: preparePath(cut, lotCents, weights),
            responsive: preparePath(cut, lotCents, weights, speed.missRateCap, "quota-cut") }))
      }));
      const score = (kind, restore) => stressOneShock(name, priced.map(({ episode, regular, shocks }) =>
        ({ episode, regular, shocks: shocks.map((row) => ({ ...row, paths: row[kind] })) })), restore);
      const allShocks = priced.flatMap(({ shocks }) => shocks);
      const completeness = { earliestIncomplete: allShocks.filter(({ earliestShortCents }) => earliestShortCents > 0).length,
        lockedOnlyIncomplete: allShocks.filter(({ earliestShortCents, locked }) => earliestShortCents === 0 && !locked).length,
        releaseOnCutOnlyIncomplete: allShocks.filter(({ earliestShortCents, responsive }) => earliestShortCents === 0 && !responsive).length,
        earliestWorstShortCents: Math.max(0, ...allShocks.map(({ earliestShortCents }) => earliestShortCents)) };
      return [name, { shockPaths: allShocks.length, completeness,
        regular: { locked: score("locked", false), releaseOnCut: score("responsive", false) },
        restored: { locked: score("locked", true), releaseOnCut: score("responsive", true) },
        samePathTimelyComparison: compareAtSameShock(priced) }];
    }));
    return { lotCents, reducedCents, durationSessions, outcomes,
      ...(frontier ? { frontier: combineWaitScales(Object.values(outcomes).map(({ rows }) => rows)) } : {}),
      ...(reliability ? { reliability: combineQuotaReliability(Object.values(outcomes).map(({ rows }) => rows)) } : {}) };
  });
  if (reliability) {
    const summarize = (selected) => combineQuotaReliability(selected.flatMap(({ outcomes }) => Object.values(outcomes).map(({ rows }) => rows)));
    return { scope: "hypothetical_quota_shock_weight_break_even_not_estimated_probability_or_out_of_sample",
      through: speed.through, baselineCapCents: CAP, policyCount: POLICIES.length, hurdlesBps: HURDLES_BPS, trials,
      byLot: Object.fromEntries([...new Set(trials.map(({ lotCents }) => lotCents))].map((lot) =>
        [lot, summarize(trials.filter(({ lotCents }) => lotCents === lot))])),
      joint: summarize(trials) };
  }
  if (frontier) return { scope: "historical_finite_wait_scale_frontier_not_a_future_optimum_or_out_of_sample_fit",
    baselineCapCents: CAP, through: speed.through, policyCount: POLICIES.length, trials,
    byLot: Object.fromEntries([...new Set(trials.map(({ lotCents }) => lotCents))].map((lot) =>
      [lot, combineWaitScales(trials.filter(({ lotCents }) => lotCents === lot).map(({ frontier: result }) => result.rows))])),
    joint: combineWaitScales(trials.map(({ frontier: result }) => result.rows)) };
  return { scope: "historical_modeled_quota_cuts_not_actual_fund_capacity_or_future_prediction", baselineCapCents: CAP,
    through: speed.through, trials };
}

module.exports = { applyQuotaShock, stressOneShock, prepareQuotaShockPanel, quantifyAddedStress, auditSpeedQuotaShock };
