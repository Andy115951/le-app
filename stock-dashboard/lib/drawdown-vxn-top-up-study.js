const { isDate, rankVxn, validateDrawdownVxnInput } = require("./drawdown-vxn-study");

const LOOKBACK = 252;
const MIN_DRAWDOWN = 10;
const RECOVERY = 22;
const RIDGE = 0.10;
const HORIZONS = [126, 252];
const TARGETS = ["returnPercent", "worstFromEntryPercent"];
const DAY_MS = 86_400_000;
// 1970-01-05 was Monday.
const week = (date) => Math.floor((Date.parse(date) / DAY_MS - 4) / 7);
const round = (value) => Number(value.toFixed(4));

function collectObservations(sessions, through) {
  const prices = sessions.map((row) => row.adjustedClose);
  const known = new Map();
  const observations = [];
  let episode = null;
  let shallowStreak = 0;
  let priorWeek;
  for (let i = 0; i < sessions.length && sessions[i].date <= through; i++) {
    const { date, adjustedClose, vxn } = sessions[i];
    if (vxn) known.set(vxn.observedOn, vxn.value);
    if (i < LOOKBACK) continue;
    const peak = Math.max(...prices.slice(i - LOOKBACK, i));
    if (adjustedClose > peak * (1 - MIN_DRAWDOWN / 100)) {
      if (++shallowStreak >= RECOVERY) episode = null;
      continue;
    }
    shallowStreak = 0;
    if (episode === null) episode = i;
    const currentWeek = week(date);
    if (currentWeek === priorWeek) continue;
    priorWeek = currentWeek;
    observations.push({
      index: i,
      date,
      episode: sessions[episode].date,
      age: i - episode,
      drawdown: (1 - adjustedClose / peak) * 100,
      vxn: vxn ? rankVxn(sessions, known, i, vxn) : null
    });
  }
  return observations;
}

function episodesOf(rows) {
  const episodes = new Map();
  for (const row of rows) {
    if (!episodes.has(row.episode)) episodes.set(row.episode, []);
    episodes.get(row.episode).push(row);
  }
  return episodes;
}

const features = (row, withVxn) => [
  row.drawdown, Math.log1p(row.age), ...(withVxn ? [row.vxn.percentile / 100] : [])
];

function fitRegression(rows, withVxn) {
  const episodes = episodesOf(rows);
  // Each observed episode contributes the same total weight, even when it lasts months.
  const weight = (row) => 1 / (episodes.size * episodes.get(row.episode).length);
  const raw = rows.map((row) => features(row, withVxn));
  const means = raw[0].map((_, j) => raw.reduce((sum, x, i) => sum + x[j] * weight(rows[i]), 0));
  const scales = means.map((mean, j) => {
    const scale = Math.sqrt(raw.reduce((sum, x, i) => sum + (x[j] - mean) ** 2 * weight(rows[i]), 0));
    return scale < 1e-9 ? 1 : scale;
  });
  const vector = (x) => [1, ...x.map((v, j) => (v - means[j]) / scales[j])];
  const n = means.length + 1;
  const matrix = Array.from({ length: n }, (_, j) =>
    Array.from({ length: n + TARGETS.length }, (_, k) => j && j === k ? RIDGE : 0));
  rows.forEach((row, i) => {
    const x = vector(raw[i]);
    const y = [...x, ...TARGETS.map((target) => row[target])];
    for (let j = 0; j < n; j++) for (let k = 0; k < y.length; k++) {
      matrix[j][k] += weight(row) * x[j] * y[k];
    }
  });
  // The weighted intercept and ridge penalty give this small Gram matrix positive pivots.
  for (let j = 0; j < n; j++) {
    const pivot = matrix[j][j];
    matrix[j] = matrix[j].map((v) => v / pivot);
    for (let k = 0; k < n; k++) {
      if (k === j) continue;
      const factor = matrix[k][j];
      matrix[k] = matrix[k].map((v, column) => v - factor * matrix[j][column]);
    }
  }
  return (row) => {
    const x = vector(features(row, withVxn));
    return Object.fromEntries(TARGETS.map((target, i) => [
      target, x.reduce((sum, v, j) => sum + v * matrix[j][n + i], 0)
    ]));
  };
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = (sorted.length - 1) / 2;
  return round((sorted[Math.floor(middle)] + sorted[Math.ceil(middle)]) / 2);
}

function summarize(rows) {
  const episodes = episodesOf(rows);
  const average = (selector) => episodes.size ? round([...episodes.values()].reduce((total, group) =>
    total + group.reduce((sum, row) => sum + selector(row), 0) / group.length, 0) / episodes.size) : null;
  const half = (key) => median([...episodes.values()].map((group) => median(group.map((row) => row[key]))));
  return {
    observations: rows.length,
    episodes: episodes.size,
    medianOfEpisodeMedianReturnPercent: half("returnPercent"),
    medianOfEpisodeMedianWorstFromEntryPercent: half("worstFromEntryPercent"),
    ...(!rows.length ? {} : { errors: Object.fromEntries(TARGETS.map((target) => [
      target, {
        drawdownOnlyMae: average((row) => Math.abs(row[target] - row.drawdownOnly[target])),
        withVxnMae: average((row) => Math.abs(row[target] - row.withVxn[target])),
        improvementPoints: average((row) =>
          Math.abs(row[target] - row.drawdownOnly[target]) - Math.abs(row[target] - row.withVxn[target]))
      }
    ])) })
  };
}

function takeNonoverlapping(rows) {
  let lastExit = -1;
  return rows.filter((row) => {
    if (row.entryIndex <= lastExit) return false;
    lastExit = row.exitIndex;
    return true;
  });
}

function buildTopUpVxnStudy(options) {
  const { sessions, trainingStart, holdoutStart, holdoutSignalEnd, evaluationEnd } = options;
  if (![trainingStart, holdoutStart, holdoutSignalEnd, evaluationEnd].every(isDate) ||
      !(trainingStart < holdoutStart && holdoutStart <= holdoutSignalEnd && holdoutSignalEnd <= evaluationEnd)) {
    throw new Error("Provide ordered trainingStart, holdoutStart, holdoutSignalEnd and evaluationEnd");
  }
  validateDrawdownVxnInput({ sessions, evaluationStart: trainingStart, evaluationEnd, drawdownPercent: MIN_DRAWDOWN });
  if (sessions.findIndex((row) => row.date >= trainingStart) < 505 || sessions.at(-1).date < evaluationEnd) {
    throw new Error("Need 505 warmup sessions and price coverage through evaluationEnd");
  }
  const observations = collectObservations(sessions, holdoutSignalEnd).filter((row) => row.date >= trainingStart);
  const development = observations.filter((row) => row.date < holdoutStart);
  const holdout = observations.filter((row) => row.date >= holdoutStart && row.episode >= holdoutStart);
  const coverage = (rows) => ({ observations: rows.length, vxnCovered: rows.filter((row) => row.vxn).length });
  const horizons = HORIZONS.map((holdingSessions) => {
    function mature(rows, before) {
      return rows.flatMap((row) => {
        const entryIndex = row.index + 1;
        const exitIndex = entryIndex + holdingSessions;
        if (!sessions[exitIndex] || sessions[exitIndex].date > evaluationEnd ||
            (before && sessions[exitIndex].date >= before)) return [];
        const entry = sessions[entryIndex].adjustedClose;
        const finish = sessions[exitIndex].adjustedClose;
        const low = Math.min(...sessions.slice(entryIndex, exitIndex + 1).map((bar) => bar.adjustedClose));
        return [{ ...row, entryIndex, exitIndex, returnPercent: (finish / entry - 1) * 100,
          worstFromEntryPercent: (low / entry - 1) * 100 }];
      });
    }
    const trainingMature = mature(development, holdoutStart);
    const holdoutMature = mature(holdout);
    const training = trainingMature.filter((row) => row.vxn);
    const paired = holdoutMature.filter((row) => row.vxn);
    const trainingEpisodes = episodesOf(training).size;
    const sampleCounts = {
      training: { ...coverage(trainingMature), episodes: trainingEpisodes },
      holdout: { ...coverage(holdoutMature), episodes: episodesOf(paired).size }
    };
    if (trainingEpisodes < 5 || training.length < 20 || !paired.length) {
      return { holdingSessions, sampleCounts, status: "insufficient_data" };
    }
    const drawdownOnly = fitRegression(training, false);
    const withVxn = fitRegression(training, true);
    const scored = paired.map((row) => ({ ...row, drawdownOnly: drawdownOnly(row), withVxn: withVxn(row) }));
    return {
      holdingSessions,
      sampleCounts,
      status: "evaluated",
      episodeWeighted: summarize(scored),
      firstCoveredObservationPerEpisode: summarize([...episodesOf(scored).values()].map((rows) => rows[0])),
      nonoverlappingHoldingWindows: summarize(takeNonoverlapping(scored))
    };
  });
  const improvesBothTargets = (metrics) => TARGETS.every((key) => metrics.errors[key].improvementPoints > 0);
  const sufficient = horizons.every((result) => result.status === "evaluated" && result.episodeWeighted.episodes >= 10);
  return {
    version: "qqq-vxn-top-up-study-v1",
    trainingStart, holdoutStart, holdoutSignalEnd, evaluationEnd,
    rule: {
      lookbackSessions: LOOKBACK, minimumDrawdownPercent: MIN_DRAWDOWN, rearmShallowerSessions: RECOVERY,
      sampling: "First qualifying close per US calendar week; selected before applying VXN availability",
      baselineFeatures: ["drawdownPercent", "log1pEpisodeAgeSessions"],
      extraFeature: "VxnPrior504SessionPercentile",
      ridgePenalty: RIDGE,
      trainingMinimumEpisodes: 5,
      trainingMinimumObservations: 20,
      screeningMinimumHoldoutEpisodes: 10
    },
    coverage: {
      training: coverage(development), holdout: coverage(holdout),
      crossBoundaryObservationsExcluded: observations.length - development.length - holdout.length
    },
    horizons,
    assessment: !sufficient ? "insufficient_episodes" : horizons.every((result) =>
      improvesBothTargets(result.episodeWeighted) && improvesBothTargets(result.firstCoveredObservationPerEpisode)
    ) ? "candidate_for_further_validation" : "no_consistent_incremental_value"
  };
}

module.exports = { buildTopUpVxnStudy, collectObservations, fitRegression };
