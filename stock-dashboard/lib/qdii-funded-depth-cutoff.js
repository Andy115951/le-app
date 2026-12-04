const { EPS } = require("./qdii-shallow-alert-ledger");

const MAX_DATES = 20;

function cutoffJointBounds(lanes, lag) {
  const names = Object.keys(lanes);
  if (names.length < 2 || names.some((name) => !Array.isArray(lanes[name]))) throw new Error("Need two matched valuation histories");
  const byDate = names.map((name) => new Map(lanes[name].map((row) => [row.nominal, row])));
  if (byDate.some((map, i) => map.size !== lanes[names[i]].length)) throw new Error("Funding months must be unique within each lane");
  let mismatchedRounds = 0;
  const common = [...byDate[0].keys()].sort().flatMap((date) => {
    const rows = byDate.map((map) => map.get(date));
    if (rows.some((row) => !row)) return [];
    if (!rows[0].episode || rows.some(({ episode }) => episode !== rows[0].episode)) { mismatchedRounds++; return []; }
    return [{ date, episode: rows[0].episode, rows }];
  });
  const scope = { valuations: names, sharedLots: common.length, mismatchedRounds,
    excludedByValuation: Object.fromEntries(names.map((name) => [name, lanes[name].length - common.length])) };
  if (!common.length || common.length > MAX_DATES) return { ...scope,
    status: common.length ? "enumeration_limit" : "no_common_funded_windows" };
  const groups = new Map();
  for (const { episode } of common) groups.set(episode, (groups.get(episode) ?? 0) + 1);
  const timely = names.map(() => 0);
  const changes = common.map(({ episode, rows }) => rows.map(({ onTime, late }, i) => {
    if (!Number.isFinite(onTime[lag]) || !Number.isFinite(late[lag])) throw new Error("Need equal fully deployed receipt paths");
    const divisor = groups.size * groups.get(episode);
    timely[i] += onTime[lag] / divisor;
    return (late[lag] - onTime[lag]) / divisor;
  }));
  const vector = timely.slice(), missed = [];
  const levels = Array.from({ length: common.length + 1 }, (_, count) => ({ exactMisses: count, paths: 0,
    allValuationsAhead: 0, allValuationsNonpositive: 0, worstAny: null, worstJoint: null }));
  const witnessed = (edgePercent) => ({ edgePercent, missed: missed.slice(), edgesByValuation: Object.fromEntries(names.map((n, i) => [n, vector[i]])) });
  function enumerate(i) {
    if (i === common.length) {
      const row = levels[missed.length], low = Math.min(...vector), high = Math.max(...vector);
      row.paths++;
      if (low > EPS) row.allValuationsAhead++;
      if (high <= EPS) row.allValuationsNonpositive++;
      if (!row.worstAny || low < row.worstAny.edgePercent - EPS) row.worstAny = witnessed(low);
      if (!row.worstJoint || high < row.worstJoint.edgePercent - EPS) row.worstJoint = witnessed(high);
      return;
    }
    enumerate(i + 1);
    const before = vector.slice();
    for (let j = 0; j < vector.length; j++) vector[j] += changes[i][j];
    missed.push(common[i].date);
    enumerate(i + 1);
    missed.pop();
    for (let j = 0; j < vector.length; j++) vector[j] = before[j];
  }
  enumerate(0);
  return { ...scope, status: "enumerated_common_misses", distinctRounds: groups.size, paths: 2 ** common.length,
    firstMissCountWithAnyLossOrTie: levels.find(({ worstAny }) => worstAny.edgePercent <= EPS)?.exactMisses ?? null,
    firstMissCountWithAllLossOrTie: levels.find(({ allValuationsNonpositive }) => allValuationsNonpositive > 0)?.exactMisses ?? null,
    byMissCount: levels };
}

module.exports = { cutoffJointBounds };
