const { replaySingleRelease } = require("./qdii-southern-entry-attribution");
const { isDate } = require("./drawdown-vxn-study");
const { VXN_POLICIES, MIXED_POLICIES, vxnCheckpointLags, vxnCalendarControls, vxnLagPayoffs } = require("./top-up-vxn-checkpoints");
const { mixedAvailabilityBound } = require("./top-up-vxn-availability-bound");
const { prioritizeVxnEvidence } = require("./top-up-vxn-evidence-priority");
const { replayArrivalPath, summarizeArrivalPathRisk } = require("./top-up-arrival-path-risk");

const MAX_LAG = 5;
const STATES = ["down", "notDown"];
const EPS = 1e-8;
const POLICIES = ["majority", "unanimous", "fixedOne", "fixedFive"];
const mean = (xs) => xs.length ? xs.reduce((sum, n) => sum + n, 0) / xs.length : null;
const range = (xs) => xs.length ? [Math.min(...xs), Math.max(...xs)] : null;

function voteForRelease(models, minVotes) {
  if (models.length !== 5 || ![3, 5].includes(minVotes) || models.some(({ rules }) => rules.length !== MAX_LAG)) {
    throw new Error("Use all five trained funding-date tables and a fixed vote threshold");
  }
  return Array.from({ length: MAX_LAG }, (_, i) => Object.fromEntries(STATES.map((state) => [state,
    { wait: models.filter(({ rules }) => rules[i][state].wait).length >= minVotes }])));
}

function grouped(rows, key) {
  const map = new Map();
  for (const row of rows) {
    const group = key(row);
    if (!map.has(group)) map.set(group, []);
    map.get(group).push(row);
  }
  return map;
}

function summarize(rows, blockSize, withinDrawdown, describeVxnDate = null, includePathRisk = false) {
  const months = grouped(rows, ({ date }) => date.slice(0, 7));
  const phases = grouped(rows, ({ index }) => index % blockSize);
  const episodes = withinDrawdown ? grouped(rows, ({ episode }) => episode) : new Map();
  const withVxn = Boolean(describeVxnDate);
  const vxnReport = (key) => {
    const windows = rows.map(({ index, lagPayoffs }) => ({ index, payoffs: lagPayoffs[key] }));
    const bound = mixedAvailabilityBound(windows, MAX_LAG);
    const verificationPriority = prioritizeVxnEvidence(windows, MAX_LAG, describeVxnDate);
    if (verificationPriority?.status === "priced" && verificationPriority.historicalEdgeRangePercent.some((edge, i) =>
      Math.abs(edge - [bound.lowerEdgePercent, bound.upperEdgePercent][i]) > EPS)) throw new Error("Timestamp priorities must match the exact calendar bound");
    return bound && { ...bound, verificationPriority };
  };
  return { lots: rows.length, months: months.size, episodes: [...episodes.keys()].sort(), nonoverlappingPhases: phases.size,
    ...(includePathRisk ? { pathRisk: summarizeArrivalPathRisk(rows, phases, episodes, POLICIES) } : {}),
    ...(withVxn ? { vxnPairedPathCoverage: rows.filter(({ fullVxnCoverage }) => fullVxnCoverage).length,
      mixedAvailability: Object.fromEntries(MIXED_POLICIES.map((key) => [key, vxnReport(key)])) } : {}),
    policies: Object.fromEntries([...(withVxn ? [...POLICIES, ...VXN_POLICIES] : POLICIES)].map((key) => {
      const score = (picks) => mean(picks.map(({ edges }) => edges[key]));
      const perEpisode = [...episodes.values()].map(score);
      const perPhase = [...phases.values()].map(score);
      const omitEpisode = perEpisode.length > 1 ? perEpisode.map((_, omit) => mean(perEpisode.filter((__, i) => i !== omit))) : [];
      const lagCounts = Array(MAX_LAG + 1).fill(0);
      for (const { decisions } of rows) lagCounts[decisions[key]]++;
      return [key, { waits: rows.length - lagCounts[0], lagCounts, meanEdgePercent: score(rows),
        equalMonthEdgePercent: mean([...months.values()].map(score)), phaseEdgeRangePercent: range(perPhase),
        positivePhases: perPhase.filter((edge) => edge > EPS).length, equalEpisodeEdgePercent: mean(perEpisode),
        worstLeaveOneEpisodeOutPercent: omitEpisode.length ? Math.min(...omitEpisode) : null,
        ...(withVxn && VXN_POLICIES.includes(key) ? { deltaVsDirectionPoints: mean(rows.map(({ edges }) => edges[key] - edges.majority)),
          changedFromDirection: rows.filter(({ decisions }) => decisions[key] !== decisions.majority).length,
          calendarControls: vxnCalendarControls(rows, months, key) } : {}) }];
    })) };
}

function scoreAllArrivals({ rows, fits, releaseLag, direction, depthAt, protocol, vxnRanks = null, priorMarketDateByDate = null,
  includePathRisk = false }) {
  if (protocol.waitSessions !== 22 || protocol.reservePercent !== 50 || !rows.length ||
      fits.some(({ status, trainMark }) => status !== "trained" || !isDate(trainMark) || trainMark >= rows[0].date)) {
    throw new Error("Daily arrival audit requires fixed earlier fits and the common day-22 replay");
  }
  const models = fits.map(({ model }) => model);
  const describeVxnDate = vxnRanks ? (index) => ({ decisionDay: rows[index].date,
    latestVxnObservationDay: rows[index].priorCloseDate,
    bufferedVxnObservationDay: priorMarketDateByDate?.get(rows[index].priorCloseDate) ?? null }) : null;
  const majority = voteForRelease(models, 3), unanimous = voteForRelease(models, 5);
  const blockSize = protocol.waitSessions + 1;
  let unsettled = 0;
  const eligible = rows.slice(0, Math.max(0, rows.length - protocol.waitSessions)).flatMap((row, index) => {
    const days = rows.slice(index, index + blockSize);
    const checkpoints = days.slice(0, MAX_LAG);
    const states = checkpoints.map(direction);
    const ranks = vxnRanks ? checkpoints.map(({ date }) => vxnRanks.get(date)) : null;
    const decisions = { majority: releaseLag(states, majority), unanimous: releaseLag(states, unanimous), fixedOne: 1, fixedFive: 5,
      ...(ranks ? vxnCheckpointLags(states, majority, ranks) : {}) };
    const lags = ranks ? [0, 1, 2, 3, 4, 5] : [...new Set([0, ...Object.values(decisions)])];
    const values = Object.fromEntries(lags.map((lag) => [lag, replaySingleRelease(days, lag, protocol)]));
    if (Object.values(values).some(({ investedCents }) => investedCents !== protocol.budgetCents)) {
      unsettled++;
      return [];
    }
    const edge = (lag) => (values[lag].valueCents / values[0].valueCents - 1) * 100;
    const edges = Object.fromEntries(Object.entries(decisions).map(([key, lag]) => [key, edge(lag)]));
    const releaseEdges = ranks ? lags.map(edge) : null;
    const paths = includePathRisk ? Object.fromEntries([...new Set([0, ...POLICIES.map((key) => decisions[key])])]
      .map((lag) => [lag, replayArrivalPath(days, lag, protocol, values[lag])])) : null;
    return [{ date: row.date, index, ...depthAt(row), decisions, edges,
      ...(paths ? { risks: Object.fromEntries([["earliest", paths[0]], ...POLICIES.map((key) => [key, paths[decisions[key]]])]) } : {}),
      ...(ranks ? { fullVxnCoverage: ranks.every((pair) => pair.every(Number.isFinite)), releaseEdges,
        lagPayoffs: vxnLagPayoffs(states, majority, ranks, releaseEdges) } : {}) }];
  });
  const band = (allowed) => summarize(eligible.filter(({ band }) => allowed.includes(band)), blockSize, true, describeVxnDate, includePathRisk);
  return { scope: "each_dealing_date_is_an_alternative_single_deposit_not_concurrent_funding", unsettled,
    markAfterDealingDays: protocol.waitSessions, all: summarize(eligible, blockSize, false, describeVxnDate, includePathRisk),
    atLeast10: band(["10to15", "15to20", "atLeast20"]), atLeast15: band(["15to20", "atLeast20"]), atLeast20: band(["atLeast20"]) };
}

module.exports = { scoreAllArrivals, voteForRelease };
