const { alignTerms } = require("./top-up-review-stage-quota-grid");

const BASE = "fixed:0:0", EPS = 1e-8;
const RATES = [0, 5, 10, 25, 50];
const CHALLENGER = "all:rise2:90";
const total = (values) => values.reduce((sum, n) => sum + n, 0);

function cutoffWeights(count, rate, synchronized) {
  if (![2, 4].includes(count) || !Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw new Error("Expected two or four cutoff lanes and a valid miss rate");
  }
  if (count === 2) return [1 - rate, rate];
  return synchronized ? [1 - rate, 0, 0, rate] : [(1 - rate) ** 2, (1 - rate) * rate, rate * (1 - rate), rate ** 2];
}

function expectedAccess(rows, id, rate, synchronized) {
  if (!rows.length) return null;
  const aggregates = rows.map(({ lanes, laneBaselineUnits }) => {
    const probabilities = cutoffWeights(lanes.length, rate, synchronized);
    let gain = 0, baseline = 0;
    for (const [j, lane] of lanes.entries()) {
      if (!probabilities[j]) continue;
      if (!Number.isFinite(lane[id])) return null;
      baseline += probabilities[j] * laneBaselineUnits[j];
      gain += probabilities[j] * laneBaselineUnits[j] * lane[id];
    }
    return { gain, baseline };
  });
  if (aggregates.some((value) => !value)) return { status: "unsettled_rule" };
  const gains = aggregates.map(({ gain }) => gain), baseline = total(aggregates.map((row) => row.baseline));
  return { status: "matched", percent: total(gains) / baseline,
    oneRoundRestoredPercent: (total(gains) - Math.max(0, ...gains)) / baseline,
    earliestAllTimelyVsThisAccessPercent: 100 * (total(rows.map(({ laneBaselineUnits }) => laneBaselineUnits[0])) / baseline - 1) };
}

function oneAdverseMiss(rows, id) {
  if (!rows.length) return null;
  const laneValue = (row, i) => {
    const weight = row.laneBaselineUnits[i], edge = row.lanes[i][id];
    return Number.isFinite(edge) ? { gain: edge * weight, weight } : null;
  };
  const timely = rows.map((row) => laneValue(row, 0));
  const misses = rows.map((row) => [1, ...(row.lanes.length === 4 ? [2] : [])].map((i) => laneValue(row, i)));
  if (timely.some((x) => !x) || misses.some((xs) => xs.some((x) => !x))) return { status: "unsettled_rule" };
  let percent = Infinity, oneRoundRestoredPercent = Infinity;
  const offer = (path) => {
    const gain = path.map((x) => x.gain), denom = total(path.map((x) => x.weight)), gross = total(gain);
    percent = Math.min(percent, gross / denom);
    oneRoundRestoredPercent = Math.min(oneRoundRestoredPercent, (gross - Math.max(0, ...gain)) / denom);
  };
  offer(timely);
  misses.forEach((lanes, i) => lanes.forEach((lane) => offer(timely.map((base, j) => j === i ? lane : base))));
  return { status: "matched", percent, oneRoundRestoredPercent };
}

function normalize(rows, rules) {
  return alignTerms({ valuation: rows }, [], rules).panels.valuation.map((row) => ({
    ...row, lanes: row.lanes.filter((_, i) => i % 2 === 0), laneBaselineUnits: row.laneBaselineUnits.filter((_, i) => i % 2 === 0)
  }));
}

function exactMissBudget(rows, id, maximumMisses) {
  if (!rows.length) return null;
  if (![0, 1, 2].includes(maximumMisses)) throw new Error("Use a miss budget from zero through two");
  const paths = rows.map((row) => row.lanes.map((lane, i) => ({
    edge: lane[id], units: row.laneBaselineUnits[i],
    misses: row.lanes.length === 4 ? [0, 1, 1, 2][i] : i,
    dates: row.entries.filter((_, j) => (row.lanes.length === 4 ? i & (2 >> j) : i === 1))
  })));
  let weakest = Infinity, guarded = Infinity, witness = null, unsettled = false, pathsTested = 0;
  const walk = (gains, seats, units, gain, left) => {
    const i = gains.length;
    if (i === rows.length) {
      pathsTested++;
      const largest = Math.max(0, ...gains);
      const score = (gain - largest) / units;
      weakest = Math.min(weakest, gain / units);
      if (score < guarded) {
        guarded = score;
        witness = { misses: seats.filter((entry) => entry.entries.length > 0),
          restoredEpisode: largest > 0 ? rows[gains.indexOf(largest)].episode : null };
      }
      return;
    }
    for (const path of paths[i]) {
      if (path.misses > left) continue;
      if (!Number.isFinite(path.edge)) { unsettled = true; continue; }
      const change = path.edge * path.units;
      walk([...gains, change], [...seats, { episode: rows[i].episode, entries: path.dates }],
        units + path.units, gain + change, left - path.misses);
    }
  };
  walk([], [], 0, 0, maximumMisses);
  return unsettled ? { status: "unsettled_rule" } : { status: "matched", percent: weakest,
    oneRoundRestoredPercent: guarded, witness, pathsTested };
}

function auditLockedMissChallenger(panels) {
  return Object.fromEntries(Object.entries(panels).map(([name, cases]) => {
    const rows = normalize(cases, [CHALLENGER]);
    const outcomes = Object.fromEntries([0, 1, 2].map((n) => [n, exactMissBudget(rows, CHALLENGER, n)]));
    const original = oneAdverseMiss(rows, CHALLENGER);
    if (original?.status !== outcomes[1]?.status ||
      (original?.status === "matched" && (Math.abs(original.percent - outcomes[1].percent) > EPS ||
        Math.abs(original.oneRoundRestoredPercent - outcomes[1].oneRoundRestoredPercent) > EPS))) {
      throw new Error("Exact two-miss diagnostic must reproduce the original one-miss results");
    }
    return [name, { rounds: rows.length, outcomes }];
  }));
}

function auditCutoffEnvelope(training, holdouts, rules) {
  const read = (cases) => normalize(cases, rules);
  const datasets = { training: read(training), ...Object.fromEntries(Object.entries(holdouts).map(([name, cases]) =>
    [name, read(cases)])) };
  const budgets = [0, 1, 2];
  const keys = [BASE, ...rules];
  const score = (rows, id, budget) => {
    const result = exactMissBudget(rows, id, budget);
    if (!result || result.status !== "matched") return result;
    const { status, percent, oneRoundRestoredPercent } = result;
    return { status, percent, oneRoundRestoredPercent };
  };
  const panels = Object.fromEntries(budgets.map((budget) => [budget,
    Object.fromEntries(Object.entries(datasets).map(([name, rows]) => [
      name, Object.fromEntries(keys.map((key) => [key, score(rows, key, budget)]))
    ]))]));
  const choose = (names, budget, guarded) => {
    if (!names.length || names.some((name) => !datasets[name].length)) return null;
    const metric = guarded ? "oneRoundRestoredPercent" : "percent";
    return keys.reduce((best, key) => {
      const outcomes = names.map((name) => panels[budget][name][key]);
      if (outcomes.some((row) => row?.status !== "matched")) return best;
      const edge = Math.min(...outcomes.map((row) => row[metric]));
      return edge > best.edgePercent + EPS ? { rule: key, edgePercent: edge } : best;
    }, { rule: BASE, edgePercent: 0 });
  };
  const names = Object.keys(holdouts);
  const funds = names.filter((name) => !name.endsWith("/index"));
  const outcome = (pick, budget) => pick && Object.fromEntries(names.map((name) => [name, panels[budget][name][pick.rule]]));
  return { candidates: keys.length, sampleRounds: Object.fromEntries(Object.entries(datasets).map(([name, rows]) => [name, rows.length])),
    budgets: Object.fromEntries(budgets.map((budget) => [budget, Object.fromEntries([false, true].map((guarded) => {
      const pick = choose(["training"], budget, guarded);
      const all = choose(names, budget, guarded), onlyFunds = choose(funds, budget, guarded);
      return [guarded ? "guarded" : "unguarded", { fitted: { pick, atTrainingBudget: outcome(pick, budget),
        ifTwoMisses: outcome(pick, 2) }, hindsight: { all, onlyFunds } }];
    }))])) };
}

function auditCutoffReliability(training, holdouts, rules) {
  const old = normalize(training, rules);
  const later = Object.fromEntries(Object.entries(holdouts).map(([id, rows]) => [id, normalize(rows, rules)]));
  const evaluate = (measure) => {
    const fitted = Object.fromEntries([false, true].map((restore) => {
      const metric = restore ? "oneRoundRestoredPercent" : "percent";
      const pick = rules.reduce((best, key) => {
        const result = measure(old, key);
        return result?.status === "matched" && result[metric] > best.edgePercent + EPS ?
          { rule: key, edgePercent: result[metric] } : best;
      }, { rule: BASE, edgePercent: 0 });
      return [restore ? "guarded" : "unguarded", pick];
    }));
    return { fitted, rules: Object.fromEntries([BASE, ...rules].map((key) => [key,
      Object.fromEntries(Object.entries(later).map(([name, rows]) => [name, measure(rows, key)]))])) };
  };
  return { trainingRounds: old.length, matchedRounds: Object.fromEntries(Object.entries(later).map(([id, rows]) => [id, rows.length])),
    expected: Object.fromEntries([false, true].map((synchronized) => [synchronized ? "synchronizedWithinRound" : "independent",
      Object.fromEntries(RATES.map((rate) => [rate, evaluate((rows, key) => expectedAccess(rows, key, rate / 100, synchronized))]))])),
    atMostOneMiss: evaluate(oneAdverseMiss) };
}

module.exports = { CHALLENGER, cutoffWeights, expectedAccess, oneAdverseMiss, exactMissBudget, auditCutoffReliability,
  auditLockedMissChallenger, auditCutoffEnvelope };
