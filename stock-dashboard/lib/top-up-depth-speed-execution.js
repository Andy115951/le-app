const { createEpisodeAge, depthGroups } = require("./top-up-depth-speed-profiles");
const { prepareQueueRounds, preparePath, queueScore } = require("./qdii-review-delay-queue-walk");
const { closurePaths, oneClosureAtMost } = require("./qdii-review-delay-outage");
const { firstReviewSignals } = require("./top-up-trend-study");
const { reviewCalendarFlags, calendarMergeVeto } = require("./top-up-review-calendar-merge");

const EARLIEST = { earliest: 1 };
const CAPS = [null, 10000, 15000, 20000, 25000];
const LOTS = [4000, 30000, 80000];
const FAST_DAYS = 22;

function selectEpisodeWeights(row, age, buckets, byGroup, fastDays = FAST_DAYS) {
  return depthGroups(row, age, fastDays).map((group) => {
    if (group && !buckets.includes(group)) throw new Error("The locked speed fit is missing a funding group");
    return byGroup[group] ?? EARLIEST;
  });
}

function lockedSpeedAllocation(speed) {
  const fit = speed.modes.find(({ fastDays }) => fastDays === FAST_DAYS)
    ?.trials.find(({ restoreInTraining }) => restoreInTraining)?.fit;
  if (!fit || fit.status !== "certified_to_tolerance" || fit.weights.length !== speed.groupsInWeightOrder.length ||
      speed.missRateCap !== 0.1 || speed.premiumBps !== 10) {
    throw new Error("Use the certified, locked 22-session speed fit and its original cost and access assumptions");
  }
  return Object.fromEntries(speed.groupsInWeightOrder.map((name, i) => [name, fit.weights[i]]));
}

function auditLockedSpeedExecution({ speed, panels, market, protocol, calendarGuard = false, includeMediumClosure = false }) {
  const byGroup = lockedSpeedAllocation(speed);
  const age = createEpisodeAge(market);
  const signals = calendarGuard ? firstReviewSignals(market.filter(({ date }) => date <= speed.through), "history")
    .filter(({ date }) => date >= "2015-01-01") : null;
  const frozen = Object.fromEntries(Object.entries(panels).map(([name, { cases, rows }]) => {
    const flags = signals ? reviewCalendarFlags(rows, signals) : null;
    return [name, Object.fromEntries(cases.filter(({ status }) => status === "matched").map((round) => {
      const weights = selectEpisodeWeights(round, age, speed.groupsInWeightOrder, byGroup);
      return [round.episode, flags ? calendarMergeVeto(round, weights, flags) : { weights }];
    }))];
  }));
  const hasWait = (weight) => Object.entries(weight).some(([id, value]) => id !== "earliest" && value > 1e-8);
  const trials = LOTS.flatMap((lotCents) => CAPS.map((capCents) => {
    const includeClosures = capCents === 20000 && (lotCents === 80000 || includeMediumClosure && lotCents === 30000);
    const prepared = prepareQueueRounds(panels, capCents ?? Infinity, lotCents, protocol, { includeClosures });
    const outcomes = Object.fromEntries(Object.entries(prepared).map(([name, rounds]) => {
      const fitted = rounds.map((round) => {
        const frozenRound = frozen[name][round.episode];
        if (!frozenRound) throw new Error("The queue must use the original locked episode roster");
        const { weights } = frozenRound;
        return { round, weights, path: preparePath(round, lotCents, weights) };
      });
      const items = fitted.map(({ path }) => path);
      const closures = includeClosures ? fitted.map(({ round, weights }) => closurePaths(round, lotCents, weights)) : null;
      return [name, { requestedWaitRounds: fitted.filter(({ round, weights }) =>
        round.stages.some((stage) => hasWait(weights[stage === 15 ? 0 : 1]))).length,
      incompleteEpisodes: fitted.filter(({ path }) => !path).map(({ round }) => round.episode),
      regular: queueScore(name, items, false), restored: queueScore(name, items, true),
      ...(closures ? { oneClosureTotal: oneClosureAtMost(name, closures, false),
        oneClosureAndRestoration: oneClosureAtMost(name, closures, true) } : {}) }];
    }));
    return { lotCents, capCents, outcomes };
  }));
  return { scope: "retrospective_execution_transfer_locked_speed_schedule_no_refitting",
    through: speed.through, fastDays: FAST_DAYS, allocation: byGroup, simulatedOrdinaryCents: protocol.ordinaryCents,
    ...(calendarGuard ? { calendarGuard: Object.fromEntries(Object.entries(frozen).map(([name, rounds]) =>
      [name, Object.values(rounds).flatMap(({ reviewClasses }) => reviewClasses.filter(({ kind }) => kind))])) } : {}),
    trials };
}

module.exports = { selectEpisodeWeights, lockedSpeedAllocation, auditLockedSpeedExecution };
