const { scanDrawdown } = require("./top-up-trend-study");
const { makePanels, chooseFrontier, measure } = require("./top-up-review-stage-terminal-frontier");

const THRESHOLDS = [[12, 17], [13, 18]], EPS = 1e-8;

function analogReviewSignals(market, thresholds) {
  if (!THRESHOLDS.some((pair) => pair.join() === thresholds?.join())) throw new Error("Use locked training-only analog thresholds");
  const rows = scanDrawdown(market, "rolling252");
  const initial = rows.find(Boolean)?.episode;
  const crossed = new Map();
  return rows.flatMap((row) => {
    if (!row?.episode || row.episode === initial) return [];
    const levels = crossed.get(row.episode) ?? new Set();
    const next = thresholds.filter((level) => !levels.has(level) && row.depth >= level - EPS);
    for (const level of next) levels.add(level);
    crossed.set(row.episode, levels);
    if (!next.length) return [];
    return [{ index: row.index, date: row.date, episode: row.episode,
      level: next.at(-1) === thresholds[0] ? 15 : 20, combined: next.length === 2 }];
  });
}

function auditStageAnalogs(training, analogTraining, later, keys, allActualEpisodes = training.map(({ episode }) => episode)) {
  const holdouts = makePanels(later, keys);
  const actualEpisodes = new Set(allActualEpisodes);
  const fit = (rows) => {
    if (new Set(rows.map(({ episode }) => episode)).size !== rows.length) {
      throw new Error("An analog fit must not duplicate a drawdown episode");
    }
    const panel = makePanels({ training: rows }, keys);
    return Object.fromEntries([false, true].map((routed) => {
      const solved = chooseFrontier(panel, keys, true, routed);
      return [routed ? "byFirstStage" : "shared", solved && { ...solved, points: solved.points.map((point) => ({
        ...point, frozenHoldouts: Object.fromEntries(holdouts.map((test) => {
          const score = measure(test, point.rule15, point.rule20, true);
          return [test.id, score && { ...score, respectsLossBudget: score.weakestPercent >= -point.maximumWeakestLossPercent - EPS }];
        }))
      })) }];
    }));
  };
  return { scope: "near_threshold_training_only_same_funded_holdout_rounds", baseline: { rounds: training.length, fit: fit(training) },
    analogs: Object.fromEntries(Object.entries(analogTraining).map(([name, rows]) => {
      const extra = rows.filter(({ episode }) => !actualEpisodes.has(episode));
      return [name, { analogRounds: rows.length, additionalDistinctRounds: extra.length, overlappingRounds: rows.length - extra.length,
        analogOnly: fit(rows), distinctAugmentation: fit([...training, ...extra]) }];
    })) };
}

module.exports = { analogReviewSignals, auditStageAnalogs, ANALOG_THRESHOLDS: THRESHOLDS };
