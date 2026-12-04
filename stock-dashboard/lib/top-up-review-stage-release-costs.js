const { exactMissBudget } = require("./top-up-review-stage-cutoff-reliability");
const { DELAY_HORIZONS } = require("./top-up-review-stage-delay-horizon");
const { ADAPTIVE_RELEASES } = require("./top-up-review-stage-adaptive-release");
const { netEdge } = require("./top-up-joint-friction");

const COSTS = [0, 10, 25], RULES = [...DELAY_HORIZONS.map((days) => `wait:${days}`), ...ADAPTIVE_RELEASES];
const EPS = 1e-8;

function costLanes(rule, price) {
  const gross = price && 100 * (price.candidateUnits / price.earliestUnits - 1);
  return COSTS.map((bps) => [`cost:${rule}:${bps}`, price
    ? netEdge(gross, price.movedUnits / price.earliestUnits, 0, bps, 0) : null]);
}

function auditReleaseCosts(panels) {
  const laterNames = Object.keys(panels).filter((name) => name.startsWith("common/"));
  const training = panels["pre2015/index"];
  const eligible = laterNames.length && laterNames.every((name) => panels[name].length);
  const matched = (result, restored) => result?.status === "matched"
    ? result[restored ? "oneRoundRestoredPercent" : "percent"] : -Infinity;
  const select = (edge) => RULES.reduce((best, id) => {
    const percent = edge(id);
    return percent > best.percent + EPS ? { id, percent } : best;
  }, { id: "earliest", percent: 0 });
  return { premiumsBps: COSTS, rules: RULES, valuations: laterNames,
    byPremium: Object.fromEntries(COSTS.map((bps) => {
      const score = (rows, id, misses) => exactMissBudget(rows, `cost:${id}:${bps}`, misses);
      const reports = Object.fromEntries(Object.entries(panels).map(([name, rows]) => [
        name, Object.fromEntries(RULES.map((id) => [id, { timely: score(rows, id, 0), stressed: score(rows, id, 1) }]))
      ]));
      const historicalFit = training?.length ? select((id) => matched(reports["pre2015/index"][id].stressed, true)) : null;
      return [bps, { historicalFit, reports,
        bestLaterTimelyHindsight: eligible
          ? select((id) => Math.min(...laterNames.map((name) => matched(reports[name][id].timely, false)))) : null,
        bestLaterGuardedHindsight: eligible
          ? select((id) => Math.min(...laterNames.map((name) => matched(reports[name][id].stressed, true)))) : null }];
    })) };
}

module.exports = { costLanes, auditReleaseCosts };
