const { hypotheticalHeadroom } = require("./top-up-capacity-training-labels");
const { configureCapacity } = require("./qdii-southern-terms-replay");
const { probabilityVertices, laneProbabilities } = require("./top-up-expected-delay-profile");
const { worstRoundSchedule } = require("./top-up-round-miss-profiles");
const { orderedFundFolds, walkFundProfiles } = require("./qdii-review-delay-walk");

const EARLIEST = [{ earliest: 1 }, { earliest: 1 }];
const SCORED = [{ ready: 1 }, {}];
const EPS = 1e-8, PREMIUM = 10, MISS_CAP = 0.1;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const profiles = [{ earliest: 1 }, ...Array.from({ length: 5 }, (_, i) => [
  { earliest: 0.5, [i + 1]: 0.5 }, { [i + 1]: 1 }
]).flat()];
const MENU = profiles.flatMap((a) => profiles.map((b) => [a, b]));
const ROUTED_MENU = [{ route: "fixed", weights: EARLIEST }, ...["fixed", "full", "partial", "preserve"].flatMap((route) =>
  MENU.slice(1).map((weights) => ({ route, weights })))];
const TRAIN_CAPS = [10000, 15000, 20000, 25000], HELD_CAPS = [12500, 17500, 22500], LOTS = [4000, 80000];

function releaseCents(lot, profile) {
  const pieces = Object.entries(profile).map(([key, weight]) => {
    const lag = key === "earliest" ? 0 : Number(key);
    if (!Number.isInteger(lag) || lag < 0 || lag > 5 || !Number.isFinite(weight) || weight < 0) {
      throw new Error("Invalid dated release fraction");
    }
    return { lag, weight };
  });
  const total = sum(pieces.map(({ weight }) => weight));
  if (Math.abs(total - 1) > EPS) throw new Error("Release fractions must spend the full stage principal");
  const cents = pieces.map(({ lag, weight }) => {
    const exact = lot * weight / total;
    return { lag, cents: Math.floor(exact), remainder: exact - Math.floor(exact) };
  }).sort((a, b) => b.remainder - a.remainder || a.lag - b.lag);
  const remainder = lot - sum(cents.map((row) => row.cents));
  if (remainder < 0 || remainder > cents.length) throw new Error("Rounding did not conserve principal");
  for (let i = 0; i < remainder; i++) cents[i].cents++;
  return cents.filter((row) => row.cents).sort((a, b) => a.lag - b.lag);
}

function queueSplit(rows, receipts, lot, weights) {
  const due = Array(rows.length).fill(0);
  for (const { index, stage, missed } of receipts) {
    const releases = releaseCents(lot, missed ? EARLIEST[0] : weights[stage === 15 ? 0 : 1]);
    for (const { lag, cents } of releases) if (index + lag < due.length) due[index + lag] += cents;
  }
  let waiting = 0;
  return rows.map(({ headroom, minOrderCents }, i) => {
    waiting += due[i];
    const fill = Math.min(waiting, headroom);
    if (fill < minOrderCents) return 0;
    waiting -= fill;
    return fill;
  });
}

function quotaAwareQueueSplit(rows, receipts, lot, weights) {
  const future = [];
  let waiting = 0, next = 0;
  return rows.map(({ quotaBelowReference, headroom, minOrderCents }, i) => {
    while (receipts[next]?.index === i) {
      const { stage, missed } = receipts[next++];
      for (const { lag, cents } of releaseCents(lot, missed ? EARLIEST[0] : weights[stage === 15 ? 0 : 1])) {
        future.push({ index: i + lag, cents });
      }
    }
    // Release only money already received; never use the later tranche to respond to today's cut.
    for (let j = future.length - 1; j >= 0; j--) {
      if (future[j].index <= i || quotaBelowReference) waiting += future.splice(j, 1)[0].cents;
    }
    const fill = Math.min(waiting, headroom);
    if (fill < minOrderCents) return 0;
    waiting -= fill;
    return fill;
  });
}

function routedQueueSplit(rows, receipts, lot, weights, route) {
  if (!["full", "partial", "preserve"].includes(route)) throw new Error("Unknown headroom route");
  const due = Array(rows.length).fill(0);
  let waiting = 0, next = 0;
  return rows.map(({ headroom, minOrderCents }, i) => {
    waiting += due[i];
    while (receipts[next]?.index === i) {
      const { stage, missed } = receipts[next++];
      const free = Math.max(0, headroom - waiting);
      const routeMatches = !missed && free >= minOrderCents && (route === "full" ? free >= lot : free < lot);
      const limit = routeMatches ? (route === "preserve" ? lot - free : lot) : 0;
      let held = 0;
      if (limit) for (const { lag, cents } of releaseCents(lot, weights[stage === 15 ? 0 : 1])) {
        if (!lag) continue;
        const delay = Math.min(cents, limit - held);
        if (i + lag < due.length) due[i + lag] += delay;
        held += delay;
      }
      waiting += lot - held;
    }
    const fill = Math.min(waiting, headroom);
    if (fill < minOrderCents) return 0;
    waiting -= fill;
    return fill;
  });
}

function withQueueClosure(plan, protocol, closedDate) {
  return configureCapacity(plan.map((row) => row.date === closedDate ? { ...row, grossCents: 0, suspended: true } : row),
    protocol, "announced");
}

function prepareQueueRounds(panels, capCents, lot, protocol, { includeClosures = false, preconfigured = false } = {}) {
  return Object.fromEntries(Object.entries(panels).map(([name, { rows, cases }]) => {
    const plan = preconfigured ? rows : hypotheticalHeadroom(rows.map((row) => ({ ...row, minOrderCents: 100 })), protocol, capCents);
    const indexed = new Map(plan.map(({ date }, i) => [date, i]));
    const reruns = new Map();
    return [name, cases.filter(({ status }) => status === "matched").map(({ episode, entries, stages, mark }) => {
      const principal = lot * stages.length;
      const makeRound = (dealing) => {
        const lanes = Array.from({ length: 2 ** stages.length }, (_, choice) => {
          const receipts = entries.map((date, j) => {
            const late = Boolean(choice & (1 << (stages.length - j - 1)));
            const index = indexed.get(date) + Number(late);
            return { index, stage: stages[j], missed: late || dealing[index]?.suspended === true };
          });
          const first = receipts[0].index;
          const span = dealing.slice(first, indexed.get(mark) + 1);
          if (!span.length || receipts.some(({ index }) => !span[index - first])) throw new Error("Receipt is out of the paired horizon");
          const arrivals = receipts.map((receipt) => ({ ...receipt, index: receipt.index - first }));
          const baseline = queueSplit(span, arrivals, lot, EARLIEST);
          const units = sum(baseline.map((cents, i) => cents / span[i].nav));
          return { span, arrivals, baseline, units, principal };
        });
        return { episode, stages, lanes };
      };
      const normal = makeRound(plan);
      if (!includeClosures) return normal;
      const dates = [...new Set(entries.flatMap((date) => plan.slice(indexed.get(date), indexed.get(date) + 7)
        .map(({ date }) => date)))].filter((date) => date < mark);
      const closures = dates.map((date) => {
        if (!reruns.has(date)) reruns.set(date, withQueueClosure(plan, protocol, date));
        return { date, round: makeRound(reruns.get(date)) };
      });
      return { ...normal, closures };
    })];
  }));
}

function queueLane(lane, lot, weights, route = "fixed", premiumBps = PREMIUM) {
  if (!Number.isFinite(premiumBps) || premiumBps < 0) throw new Error("Use a nonnegative modeled timing premium");
  const { span, arrivals, baseline, units, principal } = lane;
  const candidate = route === "fixed" ? queueSplit(span, arrivals, lot, weights) :
    route === "quota-cut" ? quotaAwareQueueSplit(span, arrivals, lot, weights) :
      routedQueueSplit(span, arrivals, lot, weights, route);
  if (sum(baseline) !== principal || sum(candidate) !== principal) return null;
  const moved = candidate.map((cents, i) => Math.max(0, cents - baseline[i]));
  const extraDays = sum(candidate.map((cents, i) => i * (cents - baseline[i]))) / principal;
  const raw = sum(candidate.map((cents, i) => (cents - baseline[i]) / span[i].nav));
  const cost = sum(moved.map((cents, i) => cents / span[i].nav)) * premiumBps / (10000 + premiumBps);
  return { gain: 100 * (raw - cost), units, movedCents: sum(moved), extraDays };
}

function preparePath(round, lot, weights, missCap = MISS_CAP, route = "fixed", premiumBps = PREMIUM) {
  const lanes = round.lanes.map((lane) => queueLane(lane, lot, weights, route, premiumBps));
  if (lanes.some((lane) => !lane)) return null;
  const options = probabilityVertices(missCap).map((rates) => {
    const p = laneProbabilities(round.stages, rates);
    return { rates, units: sum(lanes.map(({ units }, i) => units * p[i])),
      gain: [{ ready: sum(lanes.map(({ gain }, i) => gain * p[i])) }, { ready: 0 }] };
  });
  return { episode: round.episode, options, timely: lanes[0] };
}

function queueScore(cohort, items, restore, includeAccessWitness = false) {
  if (!items.length || items.some((item) => !item)) return null;
  const unitsFloor = sum(items.map(({ options }) => Math.min(...options.map(({ units }) => units))));
  const { lowerPercent, upperPercent, scenario } = worstRoundSchedule({ cohort, items, unitsFloor, restore },
    () => SCORED, ["ready"]);
  return { lowerPercent, upperPercent, restoredRound: scenario.restoredRound,
    ...(includeAccessWitness ? { accessByEpisode: scenario.ratesByEpisode } : {}),
    timelyRoundsWithChangedFills: items.filter(({ timely }) => timely.movedCents > 0).length,
    timelyMovedCents: sum(items.map(({ timely }) => timely.movedCents)),
    timelyMaxAddedDays: Math.max(...items.map(({ timely }) => timely.extraDays)) };
}

function selectQueueMenu(panels, indices, restore, menuSize = MENU.length, allowedIndices = null) {
  if (!panels.length || !indices.length || panels.some(({ candidates }) => candidates.length !== menuSize)) {
    throw new Error("Need earlier rounds in matched queue scenarios");
  }
  let best = { index: 0, edge: null };
  let eligibleMenu = 0;
  for (const index of allowedIndices ?? panels[0].candidates.keys()) {
    let edge = Infinity, valid = true;
    for (const { name, candidates } of panels) {
      const result = queueScore(name, indices.map((i) => candidates[index][i]), restore);
      if (!result) { valid = false; break; }
      edge = Math.min(edge, result.lowerPercent);
    }
    if (!valid) continue;
    eligibleMenu++;
    if (best.edge === null || edge > best.edge + EPS) best = { index, edge };
  }
  return { ...best, eligibleMenu };
}

function queueWalk(panels, fundProfiles, lot, restoreInTraining) {
  const roster = orderedFundFolds(fundProfiles);
  const names = Object.keys(panels);
  if (names.some((name) => panels[name].length !== roster.length ||
    panels[name].some(({ episode }, i) => episode !== roster[i].episode))) {
    throw new Error("Modeled queue must replay all the same mature episodes");
  }
  const unaffectedFit = walkFundProfiles(fundProfiles, { minTraining: 2, cap: MISS_CAP, basis: "tenBps", restoreInTraining });
  const grid = names.map((name) => ({ name, candidates: MENU.map((weights) => panels[name].map((round) => preparePath(round, lot, weights))) }));
  const folds = roster.flatMap(({ episode, indices }, i) => {
    if (indices.length < 2) return [];
    const { index, edge, eligibleMenu } = selectQueueMenu(grid, indices, restoreInTraining);
    return [{ episode, at: i, trainingEpisodes: indices.map((i) => roster[i].episode),
      selected: MENU[index], trainedIndex: index, trainingBestPercent: edge, eligibleMenu,
      oldContinuousFit: unaffectedFit.folds[i].weights }];
  });
  const measure = (old, restore) => Object.fromEntries(names.map((name, j) => {
    const items = folds.map((fold) => old ? preparePath(panels[name][fold.at], lot, fold.oldContinuousFit)
      : grid[j].candidates[fold.trainedIndex][fold.at]);
    const incomplete = items.flatMap((item, i) => item ? [] : [folds[i].episode]);
    return [name, { outcome: queueScore(name, items, restore), incomplete }];
  }));
  return { folds, unqueuedModel: measure(true, false), unqueuedModelRestored: measure(true, true),
    queueTrained: measure(false, false), queueTrainedRestored: measure(false, true) };
}

function capacityTransfer(panelInputs, protocol, lot, folds) {
  const at = (capCents, missCap, restore) => Object.fromEntries(Object.entries(prepareQueueRounds(panelInputs, capCents, lot, protocol))
    .map(([name, rounds]) => {
      const items = folds.map(({ at, episode, selected }) => {
        if (rounds[at]?.episode !== episode) throw new Error("Capacity transfer changed the test roster");
        return preparePath(rounds[at], lot, selected, missCap);
      });
      return [name, queueScore(name, items, restore)];
    }));
  return [10000, 15000, 20000, 25000].flatMap((capCents) => [0.1, 0.25].map((missCap) => ({
    capCents, missCap, base: at(capCents, missCap, false), withOneRestored: at(capCents, missCap, true)
  })));
}

function auditQueueDelayWalk(funds, protocol) {
  const trials = [20000, 10000].flatMap((capCents) => [4000, 80000].map((lotCents) => {
    const panels = prepareQueueRounds(funds.panels, capCents, lotCents, protocol);
    return { capCents, lotCents, fits: [false, true].map((restoreInTraining) =>
      ({ restoreInTraining, ...queueWalk(panels, funds.profiles, lotCents, restoreInTraining) })) };
  }));
  const reference = trials.find(({ capCents, lotCents }) => capCents === 20000 && lotCents === 80000);
  return { scope: "hypothetical_quota_chronological_same_principal_not_verified_channel_terms", through: funds.through,
    modeledOrdinaryCents: protocol.ordinaryCents, menuSize: MENU.length, missRateCap: MISS_CAP, premiumBps: PREMIUM, trials,
    frozenCapacityTransfer: { fitCapCents: reference.capCents, lotCents: reference.lotCents, restoreInTraining: false,
      scenarios: capacityTransfer(funds.panels, protocol, reference.lotCents, reference.fits[0].folds) } };
}

function summarizeJointQueue(grid, folds, restore) {
  const scored = Object.fromEntries(grid.map(({ name, candidates }) => [name, queueScore(name,
    folds.map(({ at, index }) => candidates[index][at]), restore)]));
  const withScores = Object.values(scored).filter(Boolean);
  return { weakestPercent: withScores.length === grid.length ? Math.min(...withScores.map((x) => x.lowerPercent)) : null,
    strongestPercent: withScores.length === grid.length ? Math.max(...withScores.map((x) => x.lowerPercent)) : null,
    contextsWithChangedTimelyFills: withScores.filter((x) => x.timelyRoundsWithChangedFills).length,
    contextsWithPositiveEdge: withScores.filter((x) => x.lowerPercent > EPS).length, contexts: grid.length,
    incomplete: grid.length - withScores.length, scores: scored };
}

function auditJointQueueDelayWalk(funds, protocol, { routeKnownRoom = false } = {}) {
  const roster = orderedFundFolds(funds.profiles);
  const menu = routeKnownRoom ? ROUTED_MENU : MENU.map((weights) => ({ route: "fixed", weights }));
  const describe = (index) => ({ selected: menu[index].weights, ...(routeKnownRoom ? { route: menu[index].route } : {}) });
  const gridFor = (caps) => caps.flatMap((cap) => LOTS.flatMap((lot) =>
    Object.entries(prepareQueueRounds(funds.panels, cap, lot, protocol)).map(([key, rounds]) => {
      if (rounds.length !== roster.length || rounds.some(({ episode }, i) => episode !== roster[i].episode)) {
        throw new Error("A limit or lot cannot silently change the joint chronology");
      }
      return { name: `${cap}/${lot}/${key}`, cap, lot,
        candidates: menu.map(({ weights, route }) => rounds.map((round) => preparePath(round, lot, weights, MISS_CAP, route))) };
    })));
  const train = gridFor(TRAIN_CAPS), held = gridFor(HELD_CAPS);
  const trials = [null, ...LOTS].flatMap((lot) => [false, true].map((restoreInTraining) => {
    const filter = (grid) => grid.filter((panel) => lot === null || panel.lot === lot);
    const prior = filter(train), unseen = filter(held);
    const fit = (allowed) => roster.flatMap(({ episode, visibleBefore, indices }, i) => {
      if (indices.length < 2) return [];
      const result = selectQueueMenu(prior, indices, restoreInTraining, menu.length, allowed);
      return [{ episode, at: i, visibleBefore, trainingRounds: indices.map((j) => roster[j].episode),
        ...result, ...describe(result.index) }];
    });
    const folds = fit(null);
    const test = (grid, decisions = folds) =>
      ({ regular: summarizeJointQueue(grid, decisions, false), restored: summarizeJointQueue(grid, decisions, true) });
    const hindsightFixed = (grid, restore) => {
      const best = selectQueueMenu(grid, folds.map(({ at }) => at), restore, menu.length);
      return { ...best, ...describe(best.index) };
    };
    const result = { lot, restoreInTraining, folds, trainCapacityHoldout: test(prior), unseenCapacityHoldout: test(unseen),
      hindsightFixedMenu: { noRestore: hindsightFixed([...prior, ...unseen], false), restore: hindsightFixed([...prior, ...unseen], true) } };
    if (routeKnownRoom) {
      const onlyRouted = fit(menu.flatMap(({ route }, i) => !i || route !== "fixed" ? [i] : []));
      result.routedOnly = { folds: onlyRouted, trainCapacityHoldout: test(prior, onlyRouted), unseenCapacityHoldout: test(unseen, onlyRouted) };
    }
    return result;
  }));
  return { scope: routeKnownRoom ? "chronological_walk_routed_by_known_same_day_headroom_then_unseen_caps"
    : "chronological_walk_one_rule_across_hypothetical_capacities_then_unseen_caps",
    through: funds.through, trainCapsCents: TRAIN_CAPS, unseenCapsCents: HELD_CAPS, lotCents: LOTS,
    missRateCap: MISS_CAP, costBps: PREMIUM, menuSize: menu.length, trials };
}

module.exports = { MENU, releaseCents, queueSplit, quotaAwareQueueSplit, routedQueueSplit, queueLane, prepareQueueRounds, preparePath, queueScore,
  withQueueClosure, selectQueueMenu, auditQueueDelayWalk, auditJointQueueDelayWalk };
