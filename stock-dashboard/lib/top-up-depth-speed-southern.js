const { ANCHOR, extractSouthernNav } = require("./qdii-southern-nav-check");
const { continuousReplayRows, configureCapacity } = require("./qdii-southern-terms-replay");
const { stageDelayCasePanel } = require("./qdii-review-delay-profiles");
const { firstReviewSignals } = require("./top-up-trend-study");
const { createEpisodeAge, depthGroups } = require("./top-up-depth-speed-profiles");
const { selectEpisodeWeights, lockedSpeedAllocation } = require("./top-up-depth-speed-execution");
const { prepareQueueRounds, preparePath, queueLane, queueScore, queueSplit } = require("./qdii-review-delay-queue-walk");
const { reviewCalendarFlags, calendarMergeVeto } = require("./top-up-review-calendar-merge");

function southernReplayNav(input) {
  const raw = extractSouthernNav(input).filter(({ date }) => date <= ANCHOR.date);
  if (raw.at(-1)?.date !== ANCHOR.date || raw.at(-1)?.unitNav !== ANCHOR.unitNav ||
      raw.some(({ unitNav, cumulativeNav }) => Math.abs(unitNav - cumulativeNav) > 1e-5)) {
    throw new Error("Verify the Southern I NAV anchor and reconcile distributions before replay");
  }
  return raw.map(({ date, unitNav }) => ({ date, nav: unitNav }));
}

function showDatedVariant(lane, lot, allocation) {
  const scored = queueLane(lane, lot, allocation);
  const dated = (fills) => fills.flatMap((cents, i) => cents ? [{ date: lane.span[i].date, cents }] : []);
  return { receipts: lane.arrivals.map(({ index, stage, missed }) => ({ date: lane.span[index].date, stage, missed })),
    edgePercent: scored ? scored.gain / scored.units : null,
    earliest: dated(lane.baseline), candidate: dated(queueSplit(lane.span, lane.arrivals, lot, allocation)) };
}

function auditLockedSpeedSouthern({ speed, market, nav, terms, protocol, calendarGuard = false }) {
  const through = terms.at(-1)?.through;
  const from = terms[0]?.from;
  if (speed.through !== through || nav.at(-1)?.date !== through ||
      protocol?.shareCode !== "021000" || terms.some(({ shareCode }) => shareCode !== protocol.shareCode)) {
    throw new Error("Use the same Southern I terms, NAV and historical evaluation endpoint");
  }
  const allocation = lockedSpeedAllocation(speed);
  const historicalMarket = market.filter(({ date }) => date <= through);
  const { rows } = continuousReplayRows(terms, protocol, historicalMarket, nav);
  const signals = firstReviewSignals(historicalMarket, "history").filter(({ date }) => date >= from);
  const { cases } = stageDelayCasePanel(rows, historicalMarket, protocol, from, signals);
  const age = createEpisodeAge(market);
  const flags = calendarGuard ? reviewCalendarFlags(rows, signals) : null;
  const reviewRoster = cases.map((row) => {
    const { episode, status, entries, stages, mark } = row;
    return { episode, status, entries, stages, mark: mark ?? null,
      groups: depthGroups(row, age, 22), sessionsBeforeReceipt: entries.map((date) => age(episode, date)),
      ...(flags ? { reviewClasses: calendarMergeVeto(row, [{ earliest: 1 }, { earliest: 1 }], flags).reviewClasses } : {}) };
  });
  const byEpisode = new Map(cases.filter(({ status }) => status === "matched").map((row) => {
    const base = selectEpisodeWeights(row, age, speed.groupsInWeightOrder, allocation);
    return [row.episode, flags ? calendarMergeVeto(row, base, flags).weights : base];
  }));
  if (!byEpisode.size) throw new Error("No mature Southern review can be compared");
  const plans = Object.fromEntries(["announced", "constant200", "uncapped"].map((name) => [name,
    { rows: configureCapacity(rows, protocol, name), cases }]));
  const trials = [4000, 80000, 160000].map((lotCents) => {
    const prepared = prepareQueueRounds(plans, null, lotCents, protocol, { preconfigured: true });
    return { lotCents, panels: Object.fromEntries(Object.entries(prepared).map(([name, rounds]) => {
      const weights = (round) => {
        const selected = byEpisode.get(round.episode);
        if (!selected) throw new Error("Queue history changed the locked Southern review roster");
        return selected;
      };
      return [name, { stress: queueScore(name, rounds.map((round) => preparePath(round, lotCents, weights(round))), false),
        rounds: rounds.map((round) => ({ episode: round.episode, weights: weights(round),
          announcedGrossOnReceipt: round.lanes[0].arrivals.map(({ index }) => round.lanes[0].span[index].grossCents),
          paths: round.lanes.map((lane) => showDatedVariant(lane, lotCents, weights(round))) })) }];
    })) };
  });
  return { scope: "historical_southern_i_announced_limits_locked_speed_actual_nav_modeled_orders", from, through,
    ordinaryCents: protocol.ordinaryCents, reviewRoster, trials };
}

module.exports = { southernReplayNav, showDatedVariant, auditLockedSpeedSouthern };
