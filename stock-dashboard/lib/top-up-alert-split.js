const { isDate } = require("./drawdown-vxn-study");
const { scanDrawdown } = require("./top-up-trend-study");
const { scoreOrders } = require("./top-up-policy-study");

const MAX_WAIT = 22;
const POLICIES = { fixed22: null, wait15: 15, wait20: 20 };
const LADDER = [5, 7.5, 10, 15, 20];
const SHIFT_BPS = 10;
const mean = (values) => values.length ? values.reduce((sum, n) => sum + n, 0) / values.length : null;

function tailOrder(snapshots, alert, level) {
  if (level !== null) {
    for (let i = alert.index; i < alert.index + MAX_WAIT; i++) {
      const current = snapshots[i];
      if (current.episode !== alert.episode) return { index: i + 1, reason: "recovered" };
      if (current.hits.includes(level)) return { index: i + 1, reason: "depth" };
    }
  }
  return { index: alert.index + 1 + MAX_WAIT, reason: "deadline" };
}

function summarize(events, policy) {
  const pairs = events.map((event) => event.policies[policy]);
  const delays = pairs.map(({ delaySessions }) => delaySessions);
  const edges = pairs.map(({ endValueEdgePercent }) => endValueEdgePercent);
  // Exchange the observed delays across rounds without looking at their returns.
  // The expected mean over random assignments only needs the marginal delay counts.
  const nullEdgeByAlert = events.map(({ edgeByDelay }) => mean(delays.map((delay) => edgeByDelay[delay])));
  const edge = mean(edges);
  const nullEdge = mean(nullEdgeByAlert);
  const worstOmission = edges.length > 1 ? mean(edges.toSorted((a, b) => a - b).slice(0, -1)) : null;
  return {
    depthFills: pairs.filter(({ reason }) => reason === "depth").length,
    recoveryFills: pairs.filter(({ reason }) => reason === "recovered").length,
    deadlineFills: pairs.filter(({ reason }) => reason === "deadline").length,
    averageDelaySessionsForTail: mean(delays),
    beatsImmediate: edges.filter((n) => n > 1e-8).length,
    meanEndValueEdgePercent: edge,
    meanLowFromPrincipalImprovementPoints: mean(pairs.map(({ lowFromPrincipalImprovementPoints }) => lowFromPrincipalImprovementPoints)),
    worstLeaveOneRoundOutEdgePercent: worstOmission,
    meanBlindSameDelayMixEdgePercent: nullEdge,
    edgeVsBlindSameDelayMixPoints: events.length ? edge - nullEdge : null
  };
}

function validateMarket(market, from, validationFrom) {
  if (!isDate(from) || !isDate(validationFrom) || from >= validationFrom ||
      !Array.isArray(market) || !market.length || market.some(({ date, adjustedClose }, i) =>
        !isDate(date) || !Number.isFinite(adjustedClose) || adjustedClose <= 0 ||
        (i > 0 && date <= market[i - 1].date))) {
    throw new Error("Use chronological NDX closes and ordered comparison dates");
  }
}

function studyAlertSplit({ market, from = "1990-01-01", validationFrom = "2015-01-01" }) {
  validateMarket(market, from, validationFrom);
  const snapshots = scanDrawdown(market, "history");
  const prices = market.map(({ adjustedClose }) => adjustedClose);
  const alerts = snapshots.filter(({ date, hits }) => date >= from && hits.includes(10));
  const pending = [];
  const events = alerts.flatMap((alert) => {
    const first = alert.index + 1;
    const mark = first + MAX_WAIT;
    if (!market[mark]) {
      pending.push(alert.date);
      return [];
    }
    const reference = scoreOrders([[first, 1]], prices, first, mark, 0);
    const edgeByDelay = Array.from({ length: MAX_WAIT + 1 }, (_, delay) =>
      50 * (prices[first] / prices[first + delay] - 1));
    const policies = Object.fromEntries(Object.entries(POLICIES).map(([key, level]) => {
      const tail = tailOrder(snapshots, alert, level);
      const delaySessions = tail.index - first;
      const result = scoreOrders([[first, 0.5], [tail.index, 0.5]], prices, first, mark, 0);
      return [key, { release: market[tail.index].date, reason: tail.reason, delaySessions,
        endValueEdgePercent: edgeByDelay[delaySessions],
        lowFromPrincipalImprovementPoints: result.worstFromFundingPercent - reference.worstFromFundingPercent }];
    }));
    return [{ alert: alert.date, firstFill: market[first].date, mark: market[mark].date, edgeByDelay, policies }];
  });
  const panel = (rows) => ({ rounds: rows.length, policies: Object.fromEntries(
    Object.keys(POLICIES).map((policy) => [policy, summarize(rows, policy)])) });
  const early = events.filter(({ mark }) => mark < validationFrom);
  const later = events.filter(({ alert }) => alert >= validationFrom);
  return {
    scope: "historical_ndx_alert_funding_equal_principal_price_index_only",
    from, validationFrom, through: market.at(-1).date, maxWaitSessions: MAX_WAIT, pending,
    splitBoundaryCrossing: events.length - early.length - later.length,
    all: panel(events), early: panel(early), later: panel(later),
    events: events.map(({ edgeByDelay, ...event }) => event)
  };
}

function scanShallowEpisodes(market) {
  let peak = 0, cycle = -1;
  const episodes = [];
  for (const [i, { adjustedClose }] of market.entries()) {
    if (adjustedClose >= peak) {
      if (episodes.at(-1)?.id === cycle) episodes.at(-1).recoveredAt = i;
      peak = adjustedClose;
      cycle = i;
      continue;
    }
    const levels = LADDER.filter((level) => adjustedClose * 100 <= peak * (100 - level));
    if (!levels.length) continue;
    if (episodes.at(-1)?.id !== cycle) episodes.push({ id: cycle, hits: new Map(), recoveredAt: null });
    const { hits } = episodes.at(-1);
    for (const level of levels) if (!hits.has(level)) hits.set(level, i);
  }
  return episodes;
}

function groupDecisionWindows(rows) {
  const blocks = [];
  for (const row of rows) {
    const last = blocks.at(-1);
    if (last && row.signal <= last.end) {
      last.rows.push(row);
      last.end = Math.max(last.end, row.mark);
    } else blocks.push({ rows: [row], end: row.mark });
  }
  return blocks;
}

function studyShallowAlerts({ market, from = "1990-01-01", validationFrom = "2015-01-01" }) {
  validateMarket(market, from, validationFrom);
  const episodes = scanShallowEpisodes(market);
  const group = (level, minDate, exclusiveMark = null) => {
    const target = LADDER[LADDER.indexOf(level) + 1];
    const signals = episodes.flatMap((episode) => {
      const signal = episode.hits.get(level);
      return signal !== undefined && market[signal].date >= minDate &&
        (!exclusiveMark || market[signal + 1 + MAX_WAIT]?.date < exclusiveMark) ? [{ episode, signal }] : [];
    });
    const rows = signals.filter(({ signal }) => market[signal + 1 + MAX_WAIT]).map(({ episode, signal }) => {
      const first = signal + 1, mark = first + MAX_WAIT;
      const depth = target === undefined ? null : episode.hits.get(target);
      const recovery = episode.recoveredAt;
      const targetIndex = Math.min(depth ?? Infinity, recovery ?? Infinity, signal + MAX_WAIT);
      const release = targetIndex + 1;
      const price = market[first].adjustedClose;
      const edgeAt = (i) => i === first ? 0 : 50 * (price / market[i].adjustedClose / (1 + SHIFT_BPS / 10_000) - 1);
      return { signal, mark, reason: targetIndex === depth ? "depth" : targetIndex === recovery ? "recovery" : "deadline",
        delay: release - first, fixed: edgeAt(mark), next: edgeAt(release), blindEdge: (delay) => edgeAt(first + delay) };
    });
    const delayMix = rows.map(({ delay }) => delay);
    for (const row of rows) row.blind = mean(delayMix.map(row.blindEdge));
    const blocks = groupDecisionWindows(rows);
    const averageBlocks = (key) => blocks.map((block) => mean(block.rows.map((row) => row[key])));
    const edges = averageBlocks("next");
    const blindReference = mean(averageBlocks("blind"));
    const nextMean = mean(edges);
    return { threshold: level, target: target ?? null, signals: signals.length, matured: rows.length,
      distinctBlocks: blocks.length, pending: signals.length - rows.length,
      reachedNextThresholdDuringHistoricalEpisode: target === undefined ? null :
        signals.filter(({ episode }) => episode.hits.has(target) &&
          (!exclusiveMark || market[episode.hits.get(target)].date < exclusiveMark)).length,
      sameCloseAsNextThreshold: target === undefined ? null :
        signals.filter(({ episode, signal }) => episode.hits.get(target) === signal).length,
      fills: Object.fromEntries(["depth", "recovery", "deadline"].map((reason) => [reason,
        rows.filter((row) => row.reason === reason).length])),
      meanFixed22ByBlockPercent: mean(averageBlocks("fixed")), meanWaitForNextByBlockPercent: nextMean,
      worstDropOneBlockPercent: edges.length >= 2 ? mean(edges.toSorted((a, b) => a - b).slice(0, -1)) : null,
      meanBlindSameDelayByBlockPercent: blindReference,
      edgeVsBlindPoints: rows.length ? nextMean - blindReference : null };
  };
  const run = (start, end) => LADDER.slice(0, -1).map((level) => group(level, start, end));
  return { scope: "historical_shallow_first_alert_lot_timing_not_more_funding_or_live_triggers",
    from, validationFrom, through: market.at(-1).date, maxWaitSessions: MAX_WAIT, tailShiftBps: SHIFT_BPS,
    all: run(from), early: run(from, validationFrom), later: run(validationFrom) };
}

module.exports = { studyAlertSplit, studyShallowAlerts, scanShallowEpisodes, groupDecisionWindows };
