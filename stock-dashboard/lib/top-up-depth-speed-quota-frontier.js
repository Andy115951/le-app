const { preparePath } = require("./qdii-review-delay-queue-walk");
const { assessQuotaReliability } = require("./top-up-depth-speed-quota-reliability");

const EPS = 1e-8;
const LEVELS = [0, 25, 50, 75, 100];
const POLICIES = LEVELS.flatMap((stage15) => LEVELS.flatMap((stage20) =>
  (stage15 || stage20 ? ["fixed", "quota-cut"] : ["fixed"]).map((route) => ({
    id: `${stage15}/${stage20}/${route}`, stage15, stage20, route
  }))));

function scaleWait(profile, percent) {
  if (!LEVELS.includes(percent)) throw new Error("Choose a declared wait scale");
  if (percent === 0) return { earliest: 1 };
  if (percent === 100) return { ...profile };
  const delayed = Object.entries(profile).filter(([day]) => day !== "earliest");
  const resized = Object.fromEntries(delayed.map(([day, value]) => [day, value * percent / 100]));
  const total = Object.values(resized).reduce((sum, weight) => sum + weight, 0);
  if (!Number.isFinite(total) || total > 1 + EPS || Object.values(resized).some((weight) => weight < 0)) {
    throw new Error("Scaled profile exceeds the original principal");
  }
  return { ...resized, earliest: Math.max(0, 1 - total) };
}

function rankWaitScales(rows, metric) {
  const qualified = rows.filter((row) => Number.isFinite(row[metric]));
  if (!qualified.some(({ stage15, stage20, [metric]: percent }) => stage15 === 0 && stage20 === 0 && Math.abs(percent) <= EPS)) {
    throw new Error("Earliest must be a feasible zero-edge benchmark in the frontier");
  }
  const winner = qualified.reduce((best, row) => row[metric] > best[metric] + EPS ||
    Math.abs(row[metric] - best[metric]) <= EPS && row.stage15 + row.stage20 < best.stage15 + best.stage20 ? row : best);
  return { best: winner.id, lowerPercent: winner[metric], qualified: qualified.length,
    strictlyAboveEarliest: qualified.filter((row) => row[metric] > EPS).length };
}

function auditWaitScales(name, prepared, lot, missCap, scoreShock, reliability = false, premiumBps) {
  const admissible = (round) => round.lanes.every(({ baseline, principal }) =>
    baseline.reduce((sum, cents) => sum + cents, 0) === principal);
  if (prepared.some(({ normal }) => !admissible(normal))) throw new Error("Nominal earliest must settle every review");
  const coverage = prepared.map(({ shocks }) => shocks.filter(({ cut }) => admissible(cut)));
  const excludedByEarliest = prepared.reduce((sum, { shocks }, i) => sum + shocks.length - coverage[i].length, 0);
  const rows = POLICIES.map((policy) => {
    const paths = prepared.map(({ episode, weights, normal }, i) => {
      const scaled = [scaleWait(weights[0], policy.stage15), scaleWait(weights[1], policy.stage20)];
      return { episode, regular: preparePath(normal, lot, scaled, missCap, policy.route, premiumBps),
        shocks: coverage[i].map(({ cut, start, stop }) =>
          ({ start, stop, paths: preparePath(cut, lot, scaled, missCap, policy.route, premiumBps) })) };
    });
    if (reliability) return { ...policy, quotaReliability: assessQuotaReliability(paths) };
    const normal = scoreShock(name, paths, false);
    const restored = scoreShock(name, paths, true);
    return { ...policy, nominal: normal.nominal.lowerPercent, nominalRestored: restored.nominal.lowerPercent,
      shock: normal.allScenariosComparable ? normal.weakestMatched.lowerPercent : null,
      shockRestored: restored.allScenariosComparable ? restored.weakestMatched.lowerPercent : null,
      candidateIncomplete: normal.unpaired };
  });
  return { excludedByEarliest, rows };
}

const METRICS = ["nominal", "nominalRestored", "shock", "shockRestored"];
function combineWaitScales(groups) {
  if (!groups.length || groups.some((rows) => rows.length !== POLICIES.length ||
      rows.some(({ id }, i) => id !== POLICIES[i].id))) throw new Error("Frontier groups must share the full ordered policy menu");
  const rows = POLICIES.map((policy, i) => ({ ...policy, ...Object.fromEntries(METRICS.map((metric) => {
    const scores = groups.map((group) => group[i][metric]);
    return [metric, scores.every(Number.isFinite) ? Math.min(...scores) : null];
  })) }));
  return { rows, conclusions: Object.fromEntries(METRICS.map((key) => [key, rankWaitScales(rows, key)])) };
}

module.exports = { POLICIES, scaleWait, rankWaitScales, auditWaitScales, combineWaitScales };
