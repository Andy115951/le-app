const { isDate } = require("./drawdown-vxn-study");

const N = 20;
const STAGES = [15, 20];
const GATES = {
  always: () => true,
  shock: ({ shock }) => shock,
  nonShock: ({ shock }) => !shock,
  down: ({ drop }) => drop,
  nonDown: ({ drop }) => !drop
};

function createReviewRegime(market) {
  if (!Array.isArray(market) || market.length < N + 2 || market.some(({ date, adjustedClose }, i) =>
    !isDate(date) || !Number.isFinite(adjustedClose) || adjustedClose <= 0 || i && date <= market[i - 1].date)) {
    throw new Error("Review regimes need ordered positive Nasdaq closes");
  }
  const logs = market.map(({ adjustedClose }, i) => i ? Math.log(adjustedClose / market[i - 1].adjustedClose) : null);
  const cache = new Map();
  return (date) => {
    if (!isDate(date)) throw new Error("Review regime requires a dealing date");
    if (cache.has(date)) return cache.get(date);
    let lo = 0, hi = market.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (market[mid].date < date) lo = mid + 1;
      else hi = mid;
    }
    const point = lo - 1;
    if (point < N + 1) throw new Error("Not enough strictly prior closes to evaluate the review regime");
    const calibration = logs.slice(point - N, point);
    const mean = calibration.reduce((total, x) => total + x, 0) / N;
    const sigma = Math.sqrt(calibration.reduce((total, x) => total + (x - mean) ** 2, 0) / (N - 1));
    const priorReturn = logs[point];
    const state = { priorDate: market[point].date, priorReturn, sigma, drop: priorReturn < 0,
      shock: sigma > 0 && priorReturn <= -2 * sigma };
    cache.set(date, state);
    return state;
  };
}

function supportedRegimeStages(eras, states, gate, minimum = 2) {
  const active = GATES[gate];
  if (!active) throw new Error("Unknown review regime");
  const byEra = Object.fromEntries(Object.entries(eras).map(([name, rows]) => [name,
    Object.fromEntries(STAGES.map((stage) => [stage, new Set(rows.filter(({ stages, entries }) =>
      stages.some((value, i) => value === stage && active(states(entries[i])))).map(({ episode }) => episode)).size]))
  ]));
  return { byEra, allowed: STAGES.filter((stage) => Object.values(byEra).every((counts) => counts[stage] >= minimum)) };
}

function gateReviewProfiles(rows, states, gate, allowed) {
  const active = GATES[gate];
  if (!active) throw new Error("Unknown review regime");
  return rows.map((round) => {
    const use = STAGES.map((stage) => round.stages.includes(stage) && allowed.includes(stage) &&
      active(states(round.entries[round.stages.indexOf(stage)])));
    const gated = (gains) => gains.map((stage, i) => use[i] ? stage : Object.fromEntries(Object.keys(stage).map((id) => [id, 0])));
    return { ...round, lanes: round.lanes.map((lane) => ({ ...lane, zeroCost: gated(lane.zeroCost), tenBps: gated(lane.tenBps) })) };
  });
}

module.exports = { GATES, createReviewRegime, supportedRegimeStages, gateReviewProfiles };
