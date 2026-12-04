const { replaySingleRelease } = require("./qdii-southern-entry-attribution");
const { compareSparseWaitPolicy, compareWarmMonitor } = require("./top-up-sparse-wait-policy");
const { payoffOverlapAudit } = require("./top-up-payoff-overlap");
const { chooseCalibratedMargins, summarizeMargin } = require("./top-up-payoff-margin");
const { fitSimilarPayoffs, WIDTHS, SUPPORT } = require("./top-up-similar-payoffs");
const { compareRelativeVolatility } = require("./top-up-relative-volatility");
const { bufferedMarkCutoff, BASES: PROXY_BASES, MARK_BUFFER_DAYS, MAX_FX_AGE_DAYS } = require("./top-up-payoff-proxy-marks");

const LAGS = [0, 1, 3, 5], PENALTY = 1, MIN_PREDICTED_EDGE_POINTS = 0.1, EPS = 1e-8;
const EXTENDED_LAGS = [...LAGS, 10, 22], EXTENDED_MARK = 44;
const CHECKPOINT_LAGS = [0, 1, 2, 3, 4, 5], BINARY = [0, 1];
const mean = (xs) => xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
const square = (x) => x * x;

function priorCloseFeatures(market) {
  const indexByDate = new Map(market.map(({ date }, i) => [date, i]));
  return ({ date, priorCloseDate }) => {
    const index = indexByDate.get(priorCloseDate);
    if (!(index >= 251) || priorCloseDate >= date || market[index + 1]?.date < date) {
      throw new Error("Payoff features need the latest strictly prior close and a warm-up");
    }
    const close = (lag) => market[index - lag].adjustedClose;
    const log = (lag) => 100 * Math.log(close(0) / close(lag));
    const changes = Array.from({ length: 20 }, (_, i) => 100 * Math.log(close(i) / close(i + 1)));
    const center = mean(changes);
    const high = Math.max(...market.slice(index - 251, index + 1).map(({ adjustedClose }) => adjustedClose));
    return [log(5), log(20), Math.sqrt(mean(changes.map((value) => square(value - center)))), (high - close(0)) / high * 100];
  };
}

function samplePayoffs(days, featureAt, protocol, { lags = LAGS, mark = protocol?.waitSessions, coveredWindow = null } = {}) {
  if (!days.length || protocol?.waitSessions !== 22 || protocol.reservePercent !== 50 ||
      !Number.isInteger(mark) || mark < lags.at(-1)) throw new Error("Use a common mark after all half-lot release choices");
  return days.slice(0, -mark).flatMap((row, i) => {
    const window = days.slice(i, i + mark + 1);
    if (coveredWindow && !coveredWindow(window)) return [];
    const values = lags.map((lag) => replaySingleRelease(window, lag, protocol));
    if (values.some(({ investedCents }) => investedCents !== protocol.budgetCents)) return [];
    return [{ date: row.date, i, x: featureAt(row), y: values.map(({ valueCents }) => (valueCents / values[0].valueCents - 1) * 100) }];
  });
}

function solveRidge(a, rhs) {
  const m = a.map((row, i) => [...row, rhs[i]]);
  for (let i = 0; i < m.length; i++) {
    const pivot = m[i][i];
    if (!Number.isFinite(pivot) || pivot < EPS) throw new Error("Invalid ridge system");
    m[i] = m[i].map((v) => v / pivot);
    for (let j = 0; j < m.length; j++) {
      if (i !== j) m[j] = m[j].map((v, k) => v - m[j][i] * m[i][k]);
    }
  }
  return m.map((row) => row.at(-1));
}

function fitPayoffs(samples, lags = LAGS) {
  const width = samples[0]?.x.length;
  const yearOf = ({ date, weightYear }) => weightYear ?? date.slice(0, 4);
  const years = new Map();
  for (const row of samples) {
    const year = yearOf(row);
    years.set(year, (years.get(year) ?? 0) + 1);
  }
  if (!width || years.size < 3 || samples.some(({ x, y }) =>
    x.length !== width || y.length !== lags.length || ![...x, ...y].every(Number.isFinite))) {
    throw new Error("Need complete payoff samples spanning at least three training years");
  }
  const weights = samples.map((row) => 1 / (years.size * years.get(yearOf(row))));
  const expectation = (xs) => xs.reduce((total, value, i) => total + weights[i] * value, 0);
  const center = Array.from({ length: width }, (_, j) => expectation(samples.map(({ x }) => x[j])));
  const scale = center.map((c, j) => Math.sqrt(expectation(samples.map(({ x }) => square(x[j] - c))))).map((n) => n > EPS ? n : 1);
  const xs = samples.map(({ x }) => standardize(x, { center, scale }));
  const system = center.map((_, j) => center.map((__, k) => (j === k ? PENALTY : 0) + expectation(xs.map((x) => x[j] * x[k]))));
  const intercepts = lags.map((_, i) => expectation(samples.map(({ y }) => y[i])));
  const coefficients = lags.map((_, i) => solveRidge(system, center.map((__, j) =>
    expectation(samples.map(({ y }, k) => xs[k][j] * (y[i] - intercepts[i]))))));
  return { center, scale, intercepts, coefficients, trainingYears: [...years.keys()].sort(), trainingLots: samples.length };
}

const standardize = (x, { center, scale }) => x.map((value, j) => (value - center[j]) / scale[j]);

function estimatesForWait(model, x, interceptOnly) {
  const scaled = standardize(x, model);
  return model.intercepts.map((level, i) => level + (interceptOnly ? 0 :
    model.coefficients[i].reduce((s, beta, j) => s + beta * scaled[j], 0)));
}

function bestWaitIndex(estimates, margin = 0) {
  let choice = 0, best = margin;
  for (let i = 1; i < estimates.length; i++) {
    if (estimates[i] > best + EPS) { choice = i; best = estimates[i]; }
  }
  return choice;
}

function chooseWait(model, x, margin = 0, interceptOnly = false, lags = LAGS) {
  return lags[bestWaitIndex(estimatesForWait(model, x, interceptOnly), margin)];
}

function scorePayoffChoices(samples, choose, { lags = LAGS, mark = 22 } = {}) {
  const picked = samples.map(({ x, y, i }) => {
    const lag = choose(x, i);
    return { i, lag, edge: y[lags.indexOf(lag)] };
  });
  const phases = new Map();
  for (const { i, edge } of picked) {
    const phase = i % (mark + 1);
    if (!phases.has(phase)) phases.set(phase, []);
    phases.get(phase).push(edge);
  }
  const waits = picked.filter(({ lag }) => lag);
  const edge = mean(picked.map((row) => row.edge));
  return { waits: waits.length, lagCounts: Object.fromEntries(lags.map((lag) => [lag, picked.filter((row) => row.lag === lag).length])),
    edgeVsEarliestPercent: edge, positivePhases: [...phases.values()].filter((phase) => mean(phase) > EPS).length,
    phases: phases.size, worstCancelOneWaitPercent: waits.length ?
      edge - Math.max(...waits.map((row) => row.edge)) / picked.length : null };
}

function evaluatePayoffs(model, samples, lags = LAGS, mark = 22) {
  const select = (margin, interceptOnly) => scorePayoffChoices(samples, (x) => chooseWait(model, x, margin, interceptOnly, lags), { lags, mark });
  return { lots: samples.length, interceptOnly: select(0, true), zeroMargin: select(0, false),
    marginTenBps: select(MIN_PREDICTED_EDGE_POINTS, false) };
}

function auditPayoffMargins(samples, edgeAt) {
  return Object.fromEntries([["zeroMargin", 0], ["marginTenBps", MIN_PREDICTED_EDGE_POINTS]].map(([key, margin]) =>
    [key, payoffOverlapAudit(samples.map((row, i) => ({ date: row.date, i: row.i, edge: edgeAt(row, i, margin) })))]));
}

function compareSimilarPayoffs(train, tests, linear, includeOverlap) {
  const predict = WIDTHS.map((h) => fitSimilarPayoffs(train, linear, h));
  const evaluation = Object.fromEntries(Object.entries(tests).map(([key, samples]) => {
    const forecasts = new Map(samples.map(({ i, x }) => [i, predict.map((fit) => fit(x).predictions)]));
    const lagAt = (i, column, margin) => {
      const values = forecasts.get(i)[column];
      return values ? LAGS[bestWaitIndex(values, margin)] : 0;
    };
    const variants = [0, 1, 2].map((variant) => {
      const decide = (i, margin) => {
        if (variant < 2) return lagAt(i, variant, margin);
        const main = lagAt(i, 0, margin);
        return main === lagAt(i, 1, margin) ? main : 0;
      };
      const score = (margin) => scorePayoffChoices(samples, (_, i) => decide(i, margin));
      const delta = ({ x, y, i }, margin) => y[LAGS.indexOf(decide(i, margin))] - y[LAGS.indexOf(chooseWait(linear, x, margin))];
      const supportedLots = [...forecasts.values()].filter((values) => variant < 2 ? values[variant] : values.every(Boolean)).length;
      return { supportedLots, zeroMargin: score(0), marginTenBps: score(MIN_PREDICTED_EDGE_POINTS),
        incrementalPoints: { zeroMargin: mean(samples.map((row) => delta(row, 0))),
          marginTenBps: mean(samples.map((row) => delta(row, MIN_PREDICTED_EDGE_POINTS))) },
        ...(includeOverlap ? { overlapVsEarliest: auditPayoffMargins(samples, ({ i, y }, _, margin) => y[LAGS.indexOf(decide(i, margin))]),
          overlapVsLinear: auditPayoffMargins(samples, (row, _, margin) => delta(row, margin)) } : {}) };
    });
    return [key, { matchedLots: samples.length, narrow: variants[0], broad: variants[1], agreement: variants[2] }];
  }));
  return { scope: "historical_fixed_gaussian_similarity_not_prospective", bandwidths: WIDTHS, support: SUPPORT, evaluation };
}

function comparePayoffTrainingBases({ training, train, tests, indexRows, featureAt, market, protocol, fundFit, includeOverlap }) {
  const through = training.at(-1).date;
  const shortYear = Number(training[0].date.slice(0, 4)), lastYear = Number(through.slice(0, 4));
  const longYear = lastYear - 19;
  const ndx = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const sample = (rows) => samplePayoffs(rows, featureAt, protocol);
  const proxyTrain = sample(training.map((row) => {
    const nav = ndx.get(row.date);
    if (!(nav > 0)) throw new Error("Index repricing needs a close on each fund training date");
    return { ...row, nav };
  }));
  if (proxyTrain.length !== train.length || proxyTrain.some(({ date }, i) => date !== train[i].date)) {
    throw new Error("Fund-calendar repricing must use unchanged dates and principal");
  }
  const marketSamples = (year) => sample(indexRows.filter(({ date }) => date <= through && date >= `${year}-01-01`));
  const short = marketSamples(shortYear), long = marketSamples(longYear);
  if (new Set(long.map(({ date }) => date.slice(0, 4))).size !== 20 ||
      new Set(short.map(({ date }) => date.slice(0, 4))).size !== lastYear - shortYear + 1) {
    throw new Error("Index training needs a complete 20-year calendar and the matching short window");
  }
  const trainingBases = { fund: train, indexMatchedCalendar: proxyTrain, indexShort: short, index20Years: long };
  return { scope: "historical_index_training_transfer_into_fund_nav_not_prospective", through,
    bases: evaluatePayoffTrainingBases(trainingBases, tests, includeOverlap, fundFit) };
}

function evaluatePayoffTrainingBases(trainingBases, tests, includeOverlap, fundFit = null) {
  return Object.fromEntries(Object.entries(trainingBases).map(([key, samples]) => {
    const model = key === "fund" && fundFit ? fundFit : fitPayoffs(samples);
    const similar = fitSimilarPayoffs(samples, model, 1);
    const evaluation = Object.fromEntries(Object.entries(tests).map(([name, rows]) => {
      const estimates = new Map(rows.map(({ i, x }) => [i, similar(x).predictions]));
      const evaluate = (lag) => {
        const score = (margin) => scorePayoffChoices(rows, (x, i) => lag(x, i, margin));
        return { zeroMargin: score(0), marginTenBps: score(MIN_PREDICTED_EDGE_POINTS),
          ...(includeOverlap ? { overlapVsEarliest: auditPayoffMargins(rows, ({ i, x, y }, _, margin) =>
            y[LAGS.indexOf(lag(x, i, margin))]) } : {}) };
      };
      return [name, { matchedLots: rows.length,
        linear: evaluate((x, _, margin) => chooseWait(model, x, margin)),
        narrow: { supportedLots: [...estimates.values()].filter(Boolean).length,
          ...evaluate((_, i, margin) => {
            const values = estimates.get(i);
            return values ? LAGS[bestWaitIndex(values, margin)] : 0;
          }) } }];
    }));
    return [key, { trainingLots: samples.length, trainingFrom: samples[0].date, trainingLastArrival: samples.at(-1).date, evaluation }];
  }));
}

function prepareProxyTraining({ training, testFrom, proxies, featureAt, protocol, firstYear, withinYear = false }) {
  const trainingThrough = training.at(-1).date, lastYear = Number(trainingThrough.slice(0, 4));
  const year = firstYear ?? Number(training[0].date.slice(0, 4)), from = `${year}-01-01`;
  const through = bufferedMarkCutoff(trainingThrough, testFrom);
  const range = { from, through, requiredYears: lastYear - year + 1 };
  const firstModeledDate = proxies.rows.find(({ date }) => date >= from)?.date;
  if (!firstModeledDate || Number(firstModeledDate.slice(0, 4)) !== year || proxies.firstPossibleDate > firstModeledDate) {
    return { ...range, status: "proxy_history_starts_late" };
  }
  const rows = proxies.rows.filter(({ date }) => date >= from && date <= through);
  const options = { coveredWindow: (window) => window.every(({ prices }) => prices !== null) &&
    (!withinYear || window[0].date.slice(0, 4) === window.at(-1).date.slice(0, 4)) };
  const sample = (basis) => samplePayoffs(rows.map((row) => ({ ...row, nav: row.prices?.[basis] })), featureAt, protocol, options);
  const control = sample("ndx");
  const matchedYears = [...new Set(control.map(({ date }) => date.slice(0, 4)))];
  const coverage = { ...range, candidateArrivalDays: Math.max(0, rows.length - protocol.waitSessions),
    matchedTrainingLots: control.length, matchedYears };
  if (matchedYears.length !== range.requiredYears) return { ...coverage, status: "incomplete_paired_years" };
  const bases = Object.fromEntries(PROXY_BASES.map((basis) => {
    const samples = basis === "ndx" ? control : sample(basis);
    if (samples.length !== control.length || samples.some(({ date }, i) => date !== control[i].date)) {
      throw new Error("Proxy repricing must keep identical training lots and dates");
    }
    return [basis, samples];
  }));
  return { ...coverage, status: "scored", bases };
}

function fitYearGuardedPayoffs(samples) {
  const years = [...new Set(samples.map(({ date }) => date.slice(0, 4)))].sort();
  if (years.length < 4) throw new Error("Year-guarded payoff fits need at least four completed years");
  const fit = (rows) => fitSimilarPayoffs(rows, fitPayoffs(rows), 1);
  const full = fit(samples);
  const omissionFits = years.map((year) => fit(samples.filter(({ date }) => !date.startsWith(year))));
  const pick = (values, margin) => values ? LAGS[bestWaitIndex(values, margin)] : 0;
  return (x, margin) => {
    const unguarded = pick(full(x).predictions, margin);
    if (!unguarded) return { unguarded, guarded: 0, veto: null };
    const estimates = omissionFits.map((one) => one(x).predictions);
    const alternatives = estimates.map((values) => pick(values, margin));
    const veto = estimates.some((values) => !values) ? "missing_support" :
      alternatives.includes(0) ? "no_positive_choice" :
        alternatives.some((lag) => lag !== unguarded) ? "changed_lag" : null;
    return { unguarded, guarded: veto ? 0 : unguarded, veto };
  };
}

function fitProxyNarrowEntry({ training, testFrom, proxies, featureAt, protocol, includeYearGuard = false }) {
  const { bases, through, matchedTrainingLots } = prepareProxyTraining({ training, testFrom, proxies, featureAt, protocol });
  if (!bases) throw new Error("Queue comparison needs the same matched short training marks");
  const fits = Object.fromEntries(["ndx", "xndx"].map((basis) => {
    const samples = bases[basis];
    return [basis, fitSimilarPayoffs(samples, fitPayoffs(samples), 1)];
  }));
  const yearGuard = includeYearGuard ? prepareProxyTraining({ training, testFrom, proxies, featureAt, protocol, withinYear: true }) : null;
  if (yearGuard && !yearGuard.bases) throw new Error("Year guard needs the matched within-year training marks");
  const guard = yearGuard ? fitYearGuardedPayoffs(yearGuard.bases.xndx) : null;
  return { through, matchedTrainingLots, testFrom, decide(basis, row, margin = 0) {
    if (row.date < testFrom || !Object.hasOwn(fits, basis)) throw new Error("Proxy queue fit is not available for this decision");
    const result = fits[basis](featureAt(row)).predictions;
    return result ? LAGS[bestWaitIndex(result, margin)] : 0;
  }, ...(guard ? { yearGuardTrainingLots: yearGuard.matchedTrainingLots, decideWithYearGuard(row, margin = 0) {
    if (row.date < testFrom) throw new Error("Proxy queue fit is not available for this decision");
    return guard(featureAt(row), margin);
  } } : {}) };
}

function compareProxyTrainingMarks({ training, tests, evaluation, proxies, featureAt, protocol, includeOverlap, includeYearGuard }) {
  const testFrom = Object.values(evaluation).map((rows) => rows[0].date).sort()[0];
  const lastYear = Number(training.at(-1).date.slice(0, 4));
  const windows = Object.fromEntries([["short", undefined], ["20Years", lastYear - 19]].map(([key, firstYear]) => {
    const { bases, ...coverage } = prepareProxyTraining({ training, testFrom, proxies, featureAt, protocol, firstYear });
    return [key, { ...coverage, ...(bases ? { bases: evaluatePayoffTrainingBases(bases, tests, includeOverlap) } : {}) }];
  }));
  const yearGuard = includeYearGuard ? compareProxyYearGuard({ training, testFrom, tests, proxies, featureAt, protocol, includeOverlap }) : null;
  return { scope: "retrospective_fx_and_distribution_training_marks_only", markBufferDays: MARK_BUFFER_DAYS,
    maxFxAgeDays: MAX_FX_AGE_DAYS, testFrom, firstPossibleDate: proxies.firstPossibleDate, windows, ...(yearGuard ? { yearGuard } : {}) };
}

function compareProxyYearGuard({ training, testFrom, tests, proxies, featureAt, protocol, includeOverlap }) {
  const { bases, ...coverage } = prepareProxyTraining({ training, testFrom, proxies, featureAt, protocol, withinYear: true });
  if (!bases) return coverage;
  const predict = fitYearGuardedPayoffs(bases.xndx);
  const margins = [["zeroMargin", 0], ["marginTenBps", MIN_PREDICTED_EDGE_POINTS]];
  const evaluate = (samples, margin) => {
    const picks = new Map(samples.map(({ i, x }) => [i, predict(x, margin)]));
    const score = (key) => scorePayoffChoices(samples, (_, i) => picks.get(i)[key]);
    const unguarded = score("unguarded"), guarded = score("guarded");
    const edge = ({ i, y }, key) => y[LAGS.indexOf(picks.get(i)[key])];
    const vetoes = [...picks.values()].map(({ veto }) => veto);
    return { unguarded, guarded, vetoedWaits: unguarded.waits - guarded.waits,
      vetoReasons: Object.fromEntries(["missing_support", "no_positive_choice", "changed_lag"].map((reason) =>
        [reason, vetoes.filter((value) => value === reason).length])),
      incrementalPoints: samples.length ? guarded.edgeVsEarliestPercent - unguarded.edgeVsEarliestPercent : null,
      ...(includeOverlap ? { guardedOverlapVsEarliest: payoffOverlapAudit(samples.map((row) =>
        ({ date: row.date, i: row.i, edge: edge(row, "guarded") }))) } : {}) };
  };
  return { ...coverage, evaluation: Object.fromEntries(Object.entries(tests).map(([key, rows]) =>
    [key, { matchedLots: rows.length, ...Object.fromEntries(margins.map(([name, margin]) => [name, evaluate(rows, margin)])) }])) };
}
function replayExtendedPayoff({ training, evaluation, market, protocol }) {
  if (!training.length || Object.values(evaluation).some((days) => !days.length || days[0].date <= training.at(-1).date)) {
    throw new Error("Extended payoff comparison must begin after completed training");
  }
  const featureAt = priorCloseFeatures(market), mark = EXTENDED_MARK;
  const sample = (days) => samplePayoffs(days, featureAt, protocol, { lags: EXTENDED_LAGS, mark });
  const project = (rows) => rows.map((row) => ({ ...row, y: row.y.slice(0, LAGS.length) }));
  const train = sample(training);
  const short = fitPayoffs(project(train));
  const extended = fitPayoffs(train, EXTENDED_LAGS);
  const compare = (days) => {
    const rows = sample(days), shortRows = project(rows);
    const shortOnly = evaluatePayoffs(short, shortRows, LAGS, mark);
    const longerChoices = evaluatePayoffs(extended, rows, EXTENDED_LAGS, mark);
    const inc = (key) => rows.length ? longerChoices[key].edgeVsEarliestPercent - shortOnly[key].edgeVsEarliestPercent : null;
    return { lots: rows.length, shortOnly, longerChoices, incrementalPoints: { zeroMargin: inc("zeroMargin"), marginTenBps: inc("marginTenBps") },
      historicalCeilingPercent: { shortOnly: mean(shortRows.map(({ y }) => Math.max(...y))),
        longerChoices: mean(rows.map(({ y }) => Math.max(...y))) } };
  };
  return { scope: "matched_single_lot_longer_release_choices_not_prospective",
    trainingThrough: training.at(-1).date, trainingLots: train.length, markDealingDays: mark, shortLags: LAGS, extendedLags: EXTENDED_LAGS,
    evaluation: Object.fromEntries(Object.entries(evaluation).map(([key, days]) => [key, compare(days)])) };
}

function checkpointRelease(rules, snapshots, margin, from = 0) {
  for (let day = from; day < rules.length; day++) {
    if (chooseWait(rules[day], snapshots[day], margin, false, BINARY) === 0) return day;
  }
  return rules.length;
}

function fitCheckpointPayoff(samples, margin, continuationFor = null) {
  const rules = Array(CHECKPOINT_LAGS.at(-1));
  for (let day = rules.length - 1; day >= 0; day--) {
    const daySamples = samples.map(({ date, snapshots, y }) => {
      const later = checkpointRelease(continuationFor ? continuationFor(date) : rules, snapshots, margin, day + 1);
      return { date, x: snapshots[day], y: [0, y[later] - y[day]] };
    });
    rules[day] = fitPayoffs(daySamples, BINARY);
  }
  return rules;
}

function fitYearHeldCheckpoint(samples, margin) {
  if (samples.some(({ date, markDate }) => typeof markDate !== "string" || markDate < date)) {
    throw new Error("Year-held checkpoint training needs an ordered mark for each lot");
  }
  const aligned = samples.filter(({ date, markDate }) => date.slice(0, 4) === markDate.slice(0, 4));
  const years = [...new Set(aligned.map(({ date }) => date.slice(0, 4)))].sort();
  const coverage = { trainingLots: aligned.length, removedCrossYearLots: samples.length - aligned.length };
  if (years.length < 4) return { ...coverage, status: "insufficient_complete_years" };
  const held = new Map(years.map((omit) => {
    const remaining = aligned.filter(({ date }) => !date.startsWith(omit));
    return [omit, { trainingYears: years.filter((year) => year !== omit), trainingLots: remaining.length,
      rules: fitCheckpointPayoff(remaining, margin) }];
  }));
  const original = fitCheckpointPayoff(aligned, margin);
  const crossFitted = fitCheckpointPayoff(aligned, margin, (date) => held.get(date.slice(0, 4)).rules);
  return { ...coverage, status: "trained", original, crossFitted,
    folds: Object.fromEntries([...held].map(([omit, { rules, ...detail }]) => [omit, detail])) };
}

function replayCheckpointPayoff({ training, evaluation, market, protocol }) {
  if (!training.length || Object.values(evaluation).some((days) => !days.length || days[0].date <= training.at(-1).date)) {
    throw new Error("Checkpoint evaluation must begin after completed training");
  }
  const featureAt = priorCloseFeatures(market);
  const sample = (days) => {
    const x = days.map(featureAt);
    return samplePayoffs(days, featureAt, protocol, { lags: CHECKPOINT_LAGS }).map((row) => ({
      ...row, snapshots: x.slice(row.i, row.i + CHECKPOINT_LAGS.at(-1)), markDate: days[row.i + protocol.waitSessions].date
    }));
  };
  const train = sample(training);
  const staticFit = fitPayoffs(train, CHECKPOINT_LAGS);
  const margins = { zeroMargin: 0, marginTenBps: MIN_PREDICTED_EDGE_POINTS };
  const dynamic = Object.fromEntries(Object.entries(margins).map(([key, margin]) => [key, fitCheckpointPayoff(train, margin)]));
  const held = Object.fromEntries(Object.entries(margins).map(([key, margin]) => [key, fitYearHeldCheckpoint(train, margin)]));
  const compare = (days) => {
    const lots = sample(days);
    const byIndex = new Map(lots.map(({ i, snapshots }) => [i, snapshots]));
    const atArrival = evaluatePayoffs(staticFit, lots, CHECKPOINT_LAGS);
    const noUpdates = (key, x, margin) => checkpointRelease(dynamic[key], Array(dynamic[key].length).fill(x), margin);
    const frozenCheckpointInputs = Object.fromEntries(Object.entries(margins).map(([key, margin]) =>
      [key, scorePayoffChoices(lots, (x) => noUpdates(key, x, margin), { lags: CHECKPOINT_LAGS })]));
    const sequential = Object.fromEntries(Object.entries(margins).map(([key, margin]) => {
      const release = (_, i) => checkpointRelease(dynamic[key], byIndex.get(i), margin);
      const report = scorePayoffChoices(lots, release, { lags: CHECKPOINT_LAGS });
      const changes = lots.flatMap(({ x, y, i }) => {
        const a = chooseWait(staticFit, x, margin, false, CHECKPOINT_LAGS), b = release(x, i);
        return a === b ? [] : [y[b] - y[a]];
      });
      const delta = lots.length ? changes.reduce((sum, v) => sum + v, 0) / lots.length : null;
      if (lots.length && Math.abs(delta - (report.edgeVsEarliestPercent - atArrival[key].edgeVsEarliestPercent)) > EPS) {
        throw new Error("Checkpoint gains must reconcile on the same lots as the fixed choice");
      }
      return [key, { ...report, changedFromArrival: changes.length, deltaVsArrivalPoints: delta,
        worstRevertOneToArrivalPoints: changes.length ? delta - Math.max(...changes) / lots.length : null,
        changedFromFrozenInputs: lots.filter(({ x, i }) => release(x, i) !== noUpdates(key, x, margin)).length,
        deltaVsFrozenInputsPoints: lots.length ? report.edgeVsEarliestPercent - frozenCheckpointInputs[key].edgeVsEarliestPercent : null }];
    }));
    const yearHeld = Object.fromEntries(Object.entries(margins).map(([key, margin]) => {
      const fit = held[key];
      if (fit.status !== "trained") return [key, { status: fit.status }];
      const decide = (name, i) => checkpointRelease(fit[name], byIndex.get(i), margin);
      const score = (name) => scorePayoffChoices(lots, (_, i) => decide(name, i), { lags: CHECKPOINT_LAGS });
      const original = score("original"), crossFitted = score("crossFitted");
      const moves = lots.flatMap(({ i, y }) => {
        const old = decide("original", i), next = decide("crossFitted", i);
        return old === next ? [] : [y[next] - y[old]];
      });
      const delta = lots.length ? moves.reduce((sum, v) => sum + v, 0) / lots.length : null;
      if (lots.length && Math.abs(delta - (crossFitted.edgeVsEarliestPercent - original.edgeVsEarliestPercent)) > EPS) {
        throw new Error("Cross-fitted decisions must reconcile on the same dates");
      }
      return [key, { status: "priced", original, crossFitted, changedLots: moves.length,
        deltaVsOriginalPoints: delta, worstRevertOnePoints: moves.length ? delta - Math.max(...moves) / lots.length : null }];
    }));
    return { lots: lots.length, atArrival, frozenCheckpointInputs, sequential, yearHeld };
  };
  const yearHeldTraining = Object.fromEntries(Object.entries(held).map(([key, { original, crossFitted, ...meta }]) => [key, meta]));
  return { scope: "matched_prior_close_checkpoints_no_prospective_evidence",
    trainingThrough: training.at(-1).date, trainingLots: train.length, maxWait: CHECKPOINT_LAGS.at(-1), yearHeldTraining,
    evaluation: Object.fromEntries(Object.entries(evaluation).map(([key, days]) => [key, compare(days)])) };
}

function comparePayoffFeature(training, evaluation, pairs, { scope, kind, channels, valid, includeOverlap = false }) {
  const covered = ({ date }) => {
    const pair = pairs.get(date);
    return pair?.length === 2 && pair.every(valid);
  };
  const train = training.filter(covered);
  const coverage = { scope, [`trainingBefore${kind}Filter`]: training.length, matchedTrainingLots: train.length };
  if (new Set(train.map(({ date }) => date.slice(0, 4))).size < 3) return { ...coverage, status: "insufficient_matched_training" };
  const fit = fitPayoffs(train);
  const aug = (rows, column) => rows.map((sample) => ({ ...sample, x: [...sample.x, pairs.get(sample.date)[column]] }));
  const exposed = [0, 1].map((column) => fitPayoffs(aug(train, column)));
  const compare = (raw) => {
    const matched = raw.filter(covered);
    const priceOnly = evaluatePayoffs(fit, matched);
    const byLag = (column) => {
      const tagged = aug(matched, column);
      const augmented = evaluatePayoffs(exposed[column], tagged);
      const selected = (x, margin) => LAGS.indexOf(chooseWait(exposed[column], x, margin));
      const baseline = (i, margin) => LAGS.indexOf(chooseWait(fit, matched[i].x, margin));
      const attribution = (margin) => {
        const changes = tagged.flatMap(({ x, y }, i) => {
          const a = baseline(i, margin), b = selected(x, margin);
          return a === b ? [] : [y[b] - y[a]];
        });
        const deltaVsPricePoints = matched.length ? changes.reduce((sum, edge) => sum + edge, 0) / matched.length : null;
        const key = margin ? "marginTenBps" : "zeroMargin";
        if (matched.length && Math.abs(deltaVsPricePoints -
            (augmented[key].edgeVsEarliestPercent - priceOnly[key].edgeVsEarliestPercent)) > EPS) {
          throw new Error("Feature changes must reconcile on exactly the same dates");
        }
        return { changedLots: changes.length, deltaVsPricePoints,
          worstRevertOneToPricePoints: changes.length ? deltaVsPricePoints - Math.max(...changes) / matched.length : null };
      };
      return { augmented, zeroMargin: attribution(0), marginTenBps: attribution(MIN_PREDICTED_EDGE_POINTS),
        ...(includeOverlap ? { overlapVsPrice: auditPayoffMargins(tagged, ({ x, y }, i, margin) =>
          y[selected(x, margin)] - y[baseline(i, margin)]) } : {}) };
    };
    return { [`priceableBefore${kind}Filter`]: raw.length, matchedLots: matched.length, priceOnly,
      [channels[0]]: byLag(0), [channels[1]]: byLag(1) };
  };
  return { ...coverage, status: "trained",
    evaluation: Object.fromEntries(Object.entries(evaluation).map(([key, rows]) => [key, compare(rows)])) };
}

function compareVxnPayoffs(training, evaluation, ranks, includeOverlap) {
  return comparePayoffFeature(training, evaluation, ranks, { scope: "historical_paired_vxn_rank_feature_publication_lag_proxy",
    kind: "Vxn", channels: ["conservativeLag1", "sensitivityLag0"], valid: (v) => Number.isFinite(v) && v >= 0 && v <= 100, includeOverlap });
}

function compareVariancePayoffs(training, evaluation, ranks, { implied, gaps }, includeOverlap) {
  const matched = (rows) => rows.filter(({ date }) => [ranks, implied, gaps].every((map) => {
    const pair = map.get(date);
    return pair?.length === 2 && pair.every(Number.isFinite);
  }));
  const train = matched(training);
  const tests = Object.fromEntries(Object.entries(evaluation).map(([key, rows]) => [key, matched(rows)]));
  const compare = (feature, scope, kind) => comparePayoffFeature(train, tests, feature, {
    scope, kind, channels: ["conservativeLag1", "sensitivityLag0"], valid: Number.isFinite, includeOverlap
  });
  return { scope: "historical_variance_gap_and_vxn_controls_common_sample",
    trainingBeforeMatch: training.length, matchedTrainingLots: train.length,
    evaluationBeforeMatch: Object.fromEntries(Object.entries(evaluation).map(([key, rows]) => [key, rows.length])),
    vxnRank: compareVxnPayoffs(train, tests, ranks, includeOverlap),
    impliedVariance: compare(implied, "historical_implied_variance_publication_lag_proxy", "ImpliedVariance"),
    varianceGap: compare(gaps, "historical_implied_minus_trailing_variance_proxy", "VarianceGap") };
}

function compareFxPayoffs(training, evaluation, moves, includeOverlap) {
  return comparePayoffFeature(training, evaluation, moves, { scope: "historical_paired_fx_change_feature_publication_lag_proxy",
    kind: "Fx", channels: ["buffer14", "buffer21"], valid: Number.isFinite, includeOverlap });
}

function compareBreadthPayoffs(training, evaluation, spreads, includeOverlap) {
  return comparePayoffFeature(training, evaluation, spreads, { scope: "historical_paired_equal_weight_relative_return_publication_lag_proxy",
    kind: "Breadth", channels: ["conservativeLag1", "sensitivityLag0"], valid: Number.isFinite, includeOverlap });
}

function compareOfrPayoffs(training, evaluation, stress, includeOverlap) {
  return Object.fromEntries(Object.entries(stress).map(([name, levels]) => [name,
    comparePayoffFeature(training, evaluation, levels, { scope: "retrospective_ofr_stress_csv_not_as_published",
      kind: "Ofr", channels: ["conservativeLag3", "sensitivityLag2"], valid: Number.isFinite, includeOverlap })]));
}

function fitEntryDecision(training, featureAt, protocol) {
  if (!training.length) throw new Error("Entry decision needs completed training");
  return { trainingThrough: training.at(-1).date, model: fitPayoffs(samplePayoffs(training, featureAt, protocol)) };
}

function payoffDecision(fit, row, featureAt, margin = 0) {
  if (!fit || fit.trainingThrough >= row.date) throw new Error("Execution decision must follow completed payoff training");
  return chooseWait(fit.model, featureAt(row), margin);
}

function replayEntryPayoff({ training, evaluation, protocol, market, vxnRanks = null, relativeVolRanks = null,
  fxMoves = null, breadthSpreads = null, indexTrainingRows = null,
  trainingProxyMarks = null, includeYearGuard = false,
  varianceFeatures = null, ofrStress = null, includeSparsePolicy = false, includePayoffOverlap = false, includeSimilarPayoffs = false }) {
  if (!training.length || Object.values(evaluation).some((days) => !days.length || days[0].date <= training.at(-1).date)) {
    throw new Error("Payoff test must begin after completed training");
  }
  const featureAt = priorCloseFeatures(market);
  const train = samplePayoffs(training, featureAt, protocol);
  const tests = Object.fromEntries(Object.entries(evaluation).map(([key, days]) => [key, samplePayoffs(days, featureAt, protocol)]));
  const model = fitPayoffs(train);
  const timelines = includeSparsePolicy ? Object.fromEntries(Object.entries(evaluation).map(([key, days]) =>
    [key, days.slice(0, -protocol.waitSessions).map((row, i) => ({ i, x: featureAt(row) }))])) : null;
  const sparse = timelines ? compareSparseWaitPolicy(train, tests, timelines, LAGS, scorePayoffChoices) : null;
  return { trainingThrough: training.at(-1).date, model, evaluation: Object.fromEntries(Object.entries(tests).map(([key, lots]) =>
    [key, { ...evaluatePayoffs(model, lots), ...(includePayoffOverlap ? { overlapVsEarliest:
      auditPayoffMargins(lots, ({ x, y }, _, margin) => y[LAGS.indexOf(chooseWait(model, x, margin))]) } : {}) }])),
    ...(varianceFeatures ? { variance: compareVariancePayoffs(train, tests, vxnRanks, varianceFeatures, includePayoffOverlap) }
      : vxnRanks ? { vxn: compareVxnPayoffs(train, tests, vxnRanks, includePayoffOverlap) } : {}),
    ...(relativeVolRanks ? { relativeVol: Object.fromEntries(Object.entries(tests).map(([key, samples]) =>
      [key, compareRelativeVolatility(samples, relativeVolRanks)])) } : {}),
    ...(fxMoves ? { fx: compareFxPayoffs(train, tests, fxMoves, includePayoffOverlap) } : {}),
    ...(breadthSpreads ? { breadth: compareBreadthPayoffs(train, tests, breadthSpreads, includePayoffOverlap) } : {}),
    ...(ofrStress ? { ofr: compareOfrPayoffs(train, tests, ofrStress, includePayoffOverlap) } : {}),
    ...(includeSimilarPayoffs ? { similarity: compareSimilarPayoffs(train, tests, model, includePayoffOverlap) } : {}),
    ...(indexTrainingRows ? { trainingTransfer: comparePayoffTrainingBases({ training, train, tests, indexRows: indexTrainingRows,
      featureAt, market, protocol, fundFit: model, includeOverlap: includePayoffOverlap }) } : {}),
    ...(trainingProxyMarks ? { proxyTraining: compareProxyTrainingMarks({ training, tests, evaluation, proxies: trainingProxyMarks,
      featureAt, protocol, includeOverlap: includePayoffOverlap, includeYearGuard }) } : {}),
    ...(sparse ? { sparsePolicy: sparse } : {}) };
}

function replayWarmMonitorEpoch({ training, windows, market, protocol }) {
  if (!training.length || Object.values(windows).some(({ calibration, evaluation }) => !calibration.length || !evaluation.length ||
      training.at(-1).date >= calibration[0].date || calibration.at(-1).date >= evaluation[0].date)) {
    throw new Error("Warm monitoring must separate training, calibration and evaluation dates");
  }
  const featureAt = priorCloseFeatures(market);
  const input = (days, keepFullCalendar) => ({
    lots: samplePayoffs(days, featureAt, protocol),
    timeline: (keepFullCalendar ? days : days.slice(0, -protocol.waitSessions)).map((row, i) => ({ i, x: featureAt(row) }))
  });
  const periods = Object.fromEntries(Object.entries(windows).map(([key, { basis, calibration, evaluation }]) =>
    [key, { basis, warm: input(calibration, true), test: input(evaluation, false) }]));
  return { trainingThrough: training.at(-1).date, ...compareWarmMonitor(samplePayoffs(training, featureAt, protocol), periods, LAGS, scorePayoffChoices) };
}

function replayMarginCalibration({ training, calibration, evaluation, market, protocol }) {
  if (!training.length || !calibration.length || training.at(-1).date >= calibration[0].date ||
      Object.values(evaluation).some((days) => !days.length || calibration.at(-1).date >= days[0].date)) {
    throw new Error("Margin calibration requires ordered, disjoint fit, calibration and test blocks");
  }
  const featureAt = priorCloseFeatures(market);
  const train = samplePayoffs(training, featureAt, protocol);
  const model = fitPayoffs(train);
  const forecast = (days) => samplePayoffs(days, featureAt, protocol).map(({ date, x, y }) => {
    const estimates = estimatesForWait(model, x, false), lag = bestWaitIndex(estimates);
    return { date, predicted: lag ? estimates[lag] : 0, realized: y[lag] };
  });
  const choice = chooseCalibratedMargins(forecast(calibration));
  const evaluate = (days) => {
    const rows = forecast(days);
    return { zeroMargin: summarizeMargin(rows, 0), tenBps: summarizeMargin(rows, 0.1),
      calibrated: summarizeMargin(rows, choice.meanMargin), quarterRobust: summarizeMargin(rows, choice.quarterRobustMargin) };
  };
  return { trainingThrough: training.at(-1).date, trainingLots: train.length, calibrationThrough: calibration.at(-1).date, ...choice,
    evaluation: Object.fromEntries(Object.entries(evaluation).map(([key, days]) => [key, evaluate(days)])) };
}

function replayAnnualEntryPayoff({ cathay, paired, protocol, market, through, vxnRanks = null, relativeVolRanks = null,
  fxMoves = null, breadthSpreads = null, indexTrainingRows = null,
  trainingProxyMarks = null, includeYearGuard = false, varianceFeatures = null, ofrStress = null, includeSparsePolicy = false,
  includeExtendedPayoff = false, includeCheckpointPayoff = false,
  includePayoffOverlap = false, includeMarginCalibration = false, includeSimilarPayoffs = false }) {
  const start = (year) => `${year}-01-01`;
  const until = Number(through.slice(0, 4));
  const window = (days, first, next) => days.filter(({ date }) => date >= start(first) && date < start(next));
  const epochs = [];
  const warmEpochs = [];
  const marginEpochs = [];
  for (let year = 2016; year <= until; year++) {
    const training = window(cathay, year - 5, year);
    const evaluation = year < 2025 ? { cathay: window(cathay, year, year + 1) } :
      Object.fromEntries(Object.entries(paired).map(([key, days]) => [key, window(days, year, year + 1)]));
    const result = replayEntryPayoff({ training, evaluation, protocol, market, vxnRanks, relativeVolRanks, fxMoves, breadthSpreads,
      varianceFeatures, ofrStress, includeSparsePolicy, includePayoffOverlap, includeSimilarPayoffs, indexTrainingRows, trainingProxyMarks,
      includeYearGuard });
    epochs.push({ year, trainingFrom: training[0].date, trainingThrough: result.trainingThrough, trainingLots: result.model.trainingLots,
      evaluation: result.evaluation, ...(result.vxn ? { vxn: result.vxn } : {}),
      ...(result.relativeVol ? { relativeVol: result.relativeVol } : {}),
      ...(result.variance ? { variance: result.variance } : {}), ...(result.fx ? { fx: result.fx } : {}),
      ...(result.breadth ? { breadth: result.breadth } : {}),
      ...(result.ofr ? { ofr: result.ofr } : {}),
      ...(result.similarity ? { similarity: result.similarity } : {}),
      ...(result.trainingTransfer ? { trainingTransfer: result.trainingTransfer } : {}),
      ...(result.proxyTraining ? { proxyTraining: result.proxyTraining } : {}),
      ...(result.sparsePolicy ? { sparsePolicy: result.sparsePolicy } : {}),
      ...(includeExtendedPayoff ? { extendedPayoff: replayExtendedPayoff({ training, evaluation, market, protocol }) } : {}),
      ...(includeCheckpointPayoff ? { checkpointPayoff: replayCheckpointPayoff({ training, evaluation, market, protocol }) } : {}) });
    if (includeMarginCalibration) {
      marginEpochs.push({ year, ...replayMarginCalibration({ training: window(cathay, year - 5, year - 1),
        calibration: window(cathay, year - 1, year), evaluation, market, protocol }) });
    }
    if (includeSparsePolicy && year >= 2017) {
      const calibrationYear = year - 1;
      const earlier = window(cathay, year - 6, calibrationYear);
      const windows = Object.fromEntries(Object.entries(evaluation).map(([key, days]) => {
        const seed = calibrationYear >= 2025 ? paired[key] : cathay;
        return [key, { basis: calibrationYear >= 2025 ? key : "cathay", calibration: window(seed, calibrationYear, year), evaluation: days }];
      }));
      warmEpochs.push({ year, calibrationYear, ...replayWarmMonitorEpoch({ training: earlier, windows, market, protocol }) });
    }
  }
  return { scope: "annual_refit_using_only_preceding_five_years_each_mark_stays_within_its_window", epochs,
    ...(includeSparsePolicy ? { warmMonitor: { scope: "five_training_years_then_one_disjoint_shadow_year_no_refit", epochs: warmEpochs } } : {}),
    ...(includeMarginCalibration ? { marginCalibration: { scope: "fixed_four_year_fit_one_year_calibration_later_test", epochs: marginEpochs } } : {}) };
}

module.exports = { priorCloseFeatures, fitPayoffs, chooseWait, estimatesForWait, bestWaitIndex, solveRidge,
  evaluatePayoffs, compareVxnPayoffs, compareFxPayoffs, compareBreadthPayoffs,
  compareVariancePayoffs, replayMarginCalibration,
  replayEntryPayoff, replayAnnualEntryPayoff, replayWarmMonitorEpoch, replayExtendedPayoff, replayCheckpointPayoff,
  fitCheckpointPayoff, fitYearHeldCheckpoint, checkpointRelease,
  fitEntryDecision, payoffDecision, fitProxyNarrowEntry, fitYearGuardedPayoffs, MIN_PREDICTED_EDGE_POINTS };
