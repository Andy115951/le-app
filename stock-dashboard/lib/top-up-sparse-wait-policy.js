const EPS = 1e-8, MIN_YEARS = 3, MIN_WAITS_PER_YEAR = 8;
const SHARES = [0.1, 0.2];
const FEATURES = ["return5", "return20", "volatility20", "drawdown252"];
const MONITOR = { lookbackWaits: 12, minimumWaits: 6, minimumMonths: 3, outcomeLagDays: 23 };
const MAX_QUARTER_AGE = 63;
const mean = (xs) => xs.reduce((s, value) => s + value, 0) / xs.length;
const triggers = ({ featureIndex, direction, threshold }, x) => direction === "low" ?
  x[featureIndex] < threshold : x[featureIndex] > threshold;

function fitSparseWaitPolicy(samples, lags) {
  const groups = new Map();
  for (const row of samples) {
    const year = row.date.slice(0, 4);
    if (!groups.has(year)) groups.set(year, []);
    groups.get(year).push(row);
  }
  if (groups.size < MIN_YEARS || samples.some(({ x, y }) =>
    x.length !== FEATURES.length || y.length !== lags.length || ![...x, ...y].every(Number.isFinite))) {
    throw new Error("Sparse policy needs complete prior-close training across at least three years");
  }
  const years = [...groups.values()];
  const candidates = FEATURES.flatMap((feature, featureIndex) => {
    const values = samples.map(({ x }) => x[featureIndex]).sort((a, b) => a - b);
    return SHARES.flatMap((share) => ["low", "high"].flatMap((direction) => {
      const rank = direction === "low" ? share : 1 - share;
      const threshold = values[Math.min(values.length - 1, Math.floor(rank * values.length))];
      const rule = { feature, featureIndex, share, direction, threshold };
      const matched = years.map((rows) => rows.filter(({ x }) => triggers(rule, x)));
      const supportedYears = matched.filter((rows) => rows.length >= MIN_WAITS_PER_YEAR).length;
      if (supportedYears < MIN_YEARS) return [];
      return lags.slice(1).map((lag, i) => {
        const edges = matched.map((rows, year) => rows.reduce((s, { y }) => s + y[i + 1], 0) / years[year].length);
        const trainingEdgePercent = mean(edges);
        const worstLeaveYearOutPercent = Math.min(...edges.map((_, omitted) => mean(edges.filter((__, j) => j !== omitted))));
        return { ...rule, lag, trainingEdgePercent, worstLeaveYearOutPercent, supportedYears,
          trainingWaits: matched.reduce((s, rows) => s + rows.length, 0) };
      });
    }));
  });
  const choose = (key) => candidates.filter((row) => row[key] > EPS).sort((a, b) =>
    b[key] - a[key] || a.trainingWaits - b.trainingWaits || a.lag - b.lag)[0] ?? null;
  return { testedCandidates: FEATURES.length * SHARES.length * 2 * (lags.length - 1), supportedCandidates: candidates.length,
    meanRule: choose("trainingEdgePercent"), robustRule: choose("worstLeaveYearOutPercent") };
}

function sparseDecision(rule, paced = false) {
  let waits = 0, seen = -1;
  return (x, i) => {
    if (paced) {
      if (!Number.isInteger(i) || i <= seen) throw new Error("Pacing needs increasing dealing-day indices");
      seen = i;
    }
    if (!rule || !triggers(rule, x)) return 0;
    if (paced && waits >= Math.floor((i + 1) * rule.share + EPS)) return 0;
    waits++;
    return rule.lag;
  };
}

function pacedChoices(rule, timeline) {
  const choose = sparseDecision(rule, true);
  const decisions = new Map(timeline.map(({ x, i }) => [i, choose(x, i)]));
  return (_, i) => {
    if (!decisions.has(i)) throw new Error("Scored dates must be on the declared dealing timeline");
    return decisions.get(i);
  };
}

function monitoredChoices(rule, timeline, priced, lags, { diagnosticsFrom = 0, maxAgeDays = Infinity } = {}) {
  const wait = sparseDecision(rule);
  const index = rule ? lags.indexOf(rule.lag) : 0;
  if (index < 0) throw new Error("Monitored policy must use a priced lag");
  const shadow = new Map(priced.map(({ i, date, y }) => [i, { month: date.slice(0, 7), edge: y[index] }]));
  const queue = [], observed = [], decisions = new Map();
  let added = 0, seen = -1, timed = 0, blockedForCoverage = 0, blockedForEdge = 0;
  for (const { x, i } of timeline) {
    if (!Number.isInteger(i) || i <= seen) throw new Error("Monitoring needs increasing dealing-day indices");
    seen = i;
    while (queue[added]?.available <= i) {
      observed.push(queue[added++]);
      if (observed.length > MONITOR.lookbackWaits) observed.shift();
    }
    while (observed.length && i - observed[0].available > maxAgeDays) observed.shift();
    const lag = wait(x);
    const outcome = shadow.get(i);
    if (lag && outcome) queue.push({ ...outcome, available: i + MONITOR.outcomeLagDays });
    const months = new Map();
    for (const { month, edge } of observed) {
      if (!months.has(month)) months.set(month, []);
      months.get(month).push(edge);
    }
    const enough = observed.length >= MONITOR.minimumWaits && months.size >= MONITOR.minimumMonths;
    const monthMeans = [...months.values()].map(mean);
    const passes = enough && (monthMeans.reduce((s, edge) => s + edge, 0) - Math.max(...monthMeans)) / (monthMeans.length - 1) > EPS;
    if (lag && i >= diagnosticsFrom) {
      if (!enough) blockedForCoverage++;
      else if (!passes) blockedForEdge++;
      else timed++;
    }
    decisions.set(i, passes ? lag : 0);
  }
  return { choose: (_, i) => {
    if (!decisions.has(i)) throw new Error("Scored dates must be on the declared dealing timeline");
    return decisions.get(i);
  }, timed, blockedForCoverage, blockedForEdge };
}

function scoreMonitor(rule, lots, timeline, lags, score, { warm = null, maxAgeDays = Infinity } = {}) {
  const offset = warm?.timeline.length ?? 0;
  const shift = (rows) => rows.map((row) => ({ ...row, i: row.i + offset }));
  const candidates = warm ? shift(lots) : lots;
  const history = warm ? [...warm.lots, ...candidates] : lots;
  const allDays = warm ? [...warm.timeline, ...shift(timeline)] : timeline;
  const { choose, ...diagnostics } = monitoredChoices(rule, allDays, history, lags, { diagnosticsFrom: offset, maxAgeDays });
  return { ...score(lots, (_, i) => choose(null, i + offset)), ...diagnostics };
}

function compareWarmMonitor(training, windows, lags, score) {
  const fit = fitSparseWaitPolicy(training, lags);
  return { fit, quarterMaxAgeDays: MAX_QUARTER_AGE, evaluation: Object.fromEntries(Object.entries(windows).map(([key, { basis, warm, test }]) => {
    if (!warm.timeline.length || warm.timeline.some(({ i }, n) => i !== n)) {
      throw new Error("Warm monitoring needs the entire ordered calibration calendar");
    }
    return [key, { calibrationBasis: basis, calibrationLots: warm.lots.length, lots: test.lots.length,
      ...Object.fromEntries(["meanRule", "robustRule"].map((mode) => [mode, {
        ungated: score(test.lots, sparseDecision(fit[mode])),
        cold: scoreMonitor(fit[mode], test.lots, test.timeline, lags, score),
        warm: scoreMonitor(fit[mode], test.lots, test.timeline, lags, score, { warm }),
        warmQuarter: scoreMonitor(fit[mode], test.lots, test.timeline, lags, score, { warm, maxAgeDays: MAX_QUARTER_AGE })
      }])) }];
  })) };
}

function compareSparseWaitPolicy(training, tests, timelines, lags, score) {
  const fit = fitSparseWaitPolicy(training, lags);
  return { scope: "single_prior_close_threshold_sparse_policy_not_forward_validation", fit,
    evaluation: Object.fromEntries(Object.entries(tests).map(([key, lots]) => [key, { lots: lots.length,
      meanRule: score(lots, sparseDecision(fit.meanRule)), robustRule: score(lots, sparseDecision(fit.robustRule)),
      pacedMeanRule: score(lots, pacedChoices(fit.meanRule, timelines[key])),
      pacedRobustRule: score(lots, pacedChoices(fit.robustRule, timelines[key])),
      monitoredMeanRule: scoreMonitor(fit.meanRule, lots, timelines[key], lags, score),
      monitoredRobustRule: scoreMonitor(fit.robustRule, lots, timelines[key], lags, score) }])),
    monitor: MONITOR };
}

module.exports = { fitSparseWaitPolicy, sparseDecision, pacedChoices, monitoredChoices, compareSparseWaitPolicy, compareWarmMonitor, scoreMonitor };
