const { isDate } = require("./drawdown-vxn-study");
const { prepareSouthernDealing, reserveModeledDca } = require("./qdii-southern-minimum-study");
const { attachShortWaitSignals, fundingDates } = require("./top-up-short-wait");
const { fundedPlan } = require("./top-up-normalized-drop");
const { releaseMatrix } = require("./top-up-normalized-one-day-ceiling");
const { trailingDirection } = require("./top-up-five-day-regime");
const { pairedHoldoutCalendar } = require("./top-up-five-day-transfer");
const { informationFrontier } = require("./top-up-information-frontier");
const { attributeShortDrawdowns, lockedDepthAtArrival } = require("./top-up-short-drawdown-attribution");
const { scoreAllArrivals, voteForRelease } = require("./top-up-short-all-arrivals");
const { replayShortExecution } = require("./top-up-short-execution");
const { vxnRankMap } = require("./top-up-vxn-five-day");
const { varianceFeatureMaps } = require("./top-up-vxn-variance");
const { relativeVolatilityRanks } = require("./top-up-relative-volatility");
const { ofrStressFeatureMaps } = require("./top-up-ofr-stress");
const { buildPayoffProxyMarks } = require("./top-up-payoff-proxy-marks");
const { continuousReplayRows, configureCapacity } = require("./qdii-southern-terms-replay");
const { replayPayoffQueue } = require("./top-up-payoff-queue");
const { auditProxyQueueHistory } = require("./top-up-proxy-queue-history");
const { replayDepthStop } = require("./top-up-depth-conditioned-stop");
const { replayWaitVeto } = require("./top-up-short-wait-veto");
const { fxMove, PUBLICATION_LAGS } = require("./top-up-five-day-fx");
const { breadthSpread } = require("./top-up-five-day-leadership");
const { replayReviewEntries } = require("./top-up-review-entry");
const { replayEntryPayoff, replayAnnualEntryPayoff, replayExtendedPayoff, replayCheckpointPayoff, priorCloseFeatures, fitEntryDecision, payoffDecision,
  fitProxyNarrowEntry,
  MIN_PREDICTED_EDGE_POINTS } =
  require("./top-up-entry-payoff");

const MAX_WAIT = 5, MIN_GROUP = 12, EPS = 1e-8;
const STATES = ["down", "notDown"];
const PAYDAYS = [1, 7, 14, 21, 28];
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

function releaseLag(active, rules, start = 0) {
  let i = start;
  while (i < MAX_WAIT && rules[i][active[i]].wait) i++;
  return i;
}

function fitStoppingRule(lots) {
  const rules = Array(MAX_WAIT);
  const fixed = (sample) => {
    let lag = 0, best = 0;
    if (sample.length >= MIN_GROUP) {
      for (let i = 1; i <= MAX_WAIT; i++) {
        const edge = mean(sample.map(({ values }) => values[i] / values[0] - 1));
        if (edge > best + EPS) { lag = i; best = edge; }
      }
    }
    return { lots: sample.length, lag };
  };
  for (let i = MAX_WAIT - 1; i >= 0; i--) {
    rules[i] = Object.fromEntries(STATES.map((state) => {
      const pool = lots.filter(({ active }) => active[i] === state);
      // Prices after the decision are outcomes used only in the completed training block.
      const continuation = pool.length >= MIN_GROUP ? mean(pool.map(({ active, values }) =>
        (values[releaseLag(active, rules, i + 1)] - values[i]) / values[0])) : null;
      return [state, { lots: pool.length, wait: continuation !== null && continuation > EPS,
        trainContinuationEdgePercent: continuation === null ? null : continuation * 100 }];
    }));
  }
  return { rules, pooled: fixed(lots), atArrival: Object.fromEntries(STATES.map((state) =>
    [state, fixed(lots.filter(({ active }) => active[0] === state))])) };
}

function checkpointMatrix(plan, direction, protocol) {
  const active = plan.flatMap(({ deposit }, i) => deposit ? [Array.from({ length: MAX_WAIT }, (_, offset) => {
    const row = plan[i + offset];
    if (!row || (offset > 0 && row.deposit)) throw new Error("Each deposit needs five pre-release checkpoints without a new deposit");
    return direction(row);
  })] : []);
  return releaseMatrix(plan, active, protocol, MAX_WAIT);
}

function scoreStoppingRule(model, trainMark, matrix, includeFrontier, depthLabels) {
  const { lots, principalCents, mark, score } = matrix;
  const sequential = lots.map(({ active }) => releaseLag(active, model.rules));
  const atArrival = lots.map(({ active }) => model.atArrival[active[0]].lag);
  const assess = (lags) => ({ ...score(lags), lagCounts: Array.from({ length: MAX_WAIT + 1 }, (_, n) => lags.filter((lag) => lag === n).length) });
  const fixedOne = lots.map(() => 1), fixedFive = lots.map(() => MAX_WAIT);
  const hindsightCeiling = lots.map(({ values }) => values.indexOf(Math.max(...values)));
  const policies = { sequential: assess(sequential), atArrival: assess(atArrival),
    pooled: assess(lots.map(() => model.pooled.lag)), fixedOne: assess(fixedOne), fixedFive: assess(fixedFive),
    hindsightCeiling: assess(hindsightCeiling) };
  const omissions = sequential.flatMap((lag, i) => lag ? [score(sequential.map((n, j) => i === j ? 0 : n)).edgeVsEarliestPercent] : []);
  return { status: "priced", lots: lots.length, principalCents, trainMark, mark, policies,
    edgeVsArrivalChoicePoints: policies.sequential.edgeVsEarliestPercent - policies.atArrival.edgeVsEarliestPercent,
    decisionsDifferentFromArrival: sequential.filter((lag, i) => lag !== atArrival[i]).length,
    worstCancelOneWaitPercent: omissions.length ? Math.min(...omissions) : null,
    ...(includeFrontier ? { informationFrontier: [1, 5].map((lag) => informationFrontier(matrix, lag)) } : {}),
    ...(depthLabels ? { byDrawdown: attributeShortDrawdowns(matrix, depthLabels, { sequential, atArrival, fixedOne, fixedFive, hindsightCeiling }) } : {}) };
}

function replayStoppingRule(trainPlan, evaluations, direction, protocol, includeFrontier = false, depthAt = null) {
  const training = checkpointMatrix(trainPlan, direction, protocol);
  if (training.failure) return { status: training.failure.status, block: "training" };
  const model = fitStoppingRule(training.lots);
  const results = Object.fromEntries(Object.entries(evaluations).map(([key, plan]) => {
    if (!plan[0] || plan[0].date <= training.mark) throw new Error("Training mark must precede the first evaluated deposit");
    const matrix = checkpointMatrix(plan, direction, protocol);
    const labels = !matrix.failure && depthAt ? plan.filter(({ deposit }) => deposit).map(depthAt) : null;
    return [key, matrix.failure ?? scoreStoppingRule(model, training.mark, matrix, includeFrontier, labels)];
  }));
  return { status: "trained", trainLots: training.lots.length, trainMark: training.mark, model, evaluations: results };
}

function walkForwardGate(blocks) {
  const positive = blocks.length === 2 && blocks.every((block) => block?.status === "priced" &&
    block.policies.sequential.edgeVsEarliestPercent > EPS);
  return { positive, robust: positive && blocks.every((block) =>
    Number.isFinite(block.worstCancelOneWaitPercent) && block.worstCancelOneWaitPercent > EPS) };
}

function scoreWalkForward(plan, direction, protocol, epochs) {
  const matrix = checkpointMatrix(plan, direction, protocol);
  if (matrix.failure) return matrix.failure;
  const funding = plan.filter(({ deposit }) => deposit);
  const decisions = matrix.lots.map(({ active }, i) => {
    const { date } = funding[i];
    const year = date.slice(0, 4), epoch = epochs[year];
    if (!epoch || epoch.verifiedThrough >= date) throw new Error("Each release needs a previously verified walk-forward epoch");
    const lag = epoch.rules ? releaseLag(active, epoch.rules) : 0;
    return { year, ungated: lag, gated: epoch.gate.positive ? lag : 0, robust: epoch.gate.robust ? lag : 0 };
  });
  const keys = ["ungated", "gated", "robust"];
  return { status: "priced", mark: matrix.mark, principalCents: matrix.principalCents, lots: matrix.lots.length,
    policies: Object.fromEntries(keys.map((key) => [key, matrix.score(decisions.map((row) => row[key]))])),
    yearly: Object.fromEntries([...new Set(decisions.map(({ year }) => year))].map((year) => {
      const rows = decisions.filter((row) => row.year === year);
      return [year, { lots: rows.length, waits: Object.fromEntries(keys.map((key) => [key, rows.filter((row) => row[key]).length])) }];
    })) };
}

function buildWalkForward({ day, cathay, paired, through, direction, protocol, makePlan }) {
  const firstYear = 2019, lastYear = Number(through.slice(0, 4));
  const plan = (rows, from, to) => makePlan(rows, day, from, to);
  const epochs = Object.fromEntries(Array.from({ length: lastYear - firstYear + 1 }, (_, i) => {
    const year = firstYear + i, start = (y) => `${y}-01-01`, end = (y) => `${y}-12-31`;
    const training = plan(cathay, start(year - 8), end(year - 5));
    const result = replayStoppingRule(training, {
      first: plan(cathay, start(year - 4), end(year - 3)), second: plan(cathay, start(year - 2), end(year - 1))
    }, direction, protocol);
    const blocks = Object.values(result.evaluations ?? {});
    return [year, { trainMark: result.trainMark ?? null, trainLots: result.trainLots ?? null, verifiedThrough: end(year - 1),
      gate: walkForwardGate(blocks), rules: result.model?.rules ?? null, checks: blocks.map((block) => ({ mark: block.mark, status: block.status,
        lots: block.lots ?? null,
        edgeVsEarliestPercent: block.policies?.sequential.edgeVsEarliestPercent ?? null,
        worstCancelOneWaitPercent: block.worstCancelOneWaitPercent ?? null })) }];
  }));
  const windows = { cathay2019to2024: plan(cathay, "2019-01-01", "2024-12-31"),
    ...Object.fromEntries(Object.entries(paired).map(([name, rows]) => [`${name}From2025`, plan(rows, "2025-01-01", through)])) };
  return { epochs, evaluations: Object.fromEntries(Object.entries(windows).map(([key, p]) =>
    [key, scoreWalkForward(p, direction, protocol, epochs)])) };
}

function buildSequentialStopStudy({ through, market, cathay, southern, protocol, includeFrontier = false, includeWalkForward = false,
  includeDrawdownAttribution = false, includeAllArrivals = false, includeDepthConditioning = false, includeArrivalPathRisk = false,
  executionTerms = null, includeExecutionFrontier = false, includeWaitVeto = false, includeEntryPayoff = false, payoffVxn = null,
  includeVxnVariance = false, payoffOfr = null, payoffRelativeVol = null,
  includePayoffExecution = false, includePayoffQueue = false, includeTailSensitivity = false, includeQueueFrontier = false, payoffFxRates = null,
  includeSparsePolicy = false, includeExtendedPayoff = false, includeCheckpointPayoff = false, checkpointVxn = null, payoffNdxe = null,
  includePayoffOverlap = false, includeFirstFillChoice = false, includeExecutionSelector = false, includeExecutionSelectorQueue = false,
  includeMarginCalibration = false, includeSimilarPayoffs = false, includeIndexTraining = false, payoffProxyInputs = null,
  proxyQueueTerms = null, proxyQueueHistoryNav = null, includeYearGuard = false,
  includeReviewEntry = false, includeReviewCutoff = false, reviewVxn = null, includeReviewPlacebo = false, includeReviewRisk = false,
  includeReviewNormalized = false, includeReviewJoint = false, includeReviewRoundLags = false, includeReviewRoundAccess = false,
  includeReviewNqBound = false, includeReviewContinuation = false }) {
  if (!isDate(through) || through < "2026-01-01" || protocol?.reservePercent !== 50 || protocol.waitSessions !== 22) {
    throw new Error("Use the paired evaluation periods, half lot and day-22 mark");
  }
  if (proxyQueueTerms && (!payoffProxyInputs || proxyQueueTerms.length !== 3 || proxyQueueTerms.at(-1).through !== through)) {
    throw new Error("Proxy queue needs matched training data and the three reviewed Southern announcement periods");
  }
  if (proxyQueueHistoryNav && !payoffProxyInputs) throw new Error("Historical proxy queue needs the original matched training inputs");
  if (includeYearGuard && !payoffProxyInputs) throw new Error("Year guard needs the original matched proxy training inputs");
  market = market.filter(({ date }) => date !== "2019-04-19");
  const direction = trailingDirection(market);
  const priorMarketDateByDate = checkpointVxn ? new Map(market.slice(1).map(({ date }, i) => [date, market[i].date])) : null;
  const depthAt = includeDrawdownAttribution || includeAllArrivals || includeArrivalPathRisk || includeDepthConditioning || includeWaitVeto ||
    includeQueueFrontier || checkpointVxn ? lockedDepthAtArrival(market) : null;
  const monthlyDepthAt = includeDrawdownAttribution ? depthAt : null;
  const paired = pairedHoldoutCalendar(market, { cathay, southern }, "2025-01-01", through);
  const daily = (nav, from, through) => reserveModeledDca(attachShortWaitSignals(
    prepareSouthernDealing({ market, nav, from, through, protocol }).rows, market), protocol.ordinaryCents, 20000, 100);
  const old = daily(cathay, "2011-01-01", "2014-12-31");
  const main = daily(cathay, "2015-01-01", "2019-12-31");
  const later = { cathay2020to2024: daily(cathay, "2020-01-01", "2024-12-31"),
    cathayFrom2025: daily(paired.nav.cathay, "2025-01-01", through), southernFrom2025: daily(paired.nav.southern, "2025-01-01", through) };
  const makePlan = (rows, day, from = "", through = rows.at(-1).date) => fundedPlan(rows, fundingDates(rows, day).flatMap((lot) => {
    const end = lot.index + protocol.waitSessions;
    return lot.scheduledDate >= from && rows[end]?.date <= through ? [{ ...lot, end }] : [];
  }));
  const usePayoffQueue = includePayoffQueue || includeTailSensitivity || includeQueueFrontier;
  const fitPayoffVariants = includePayoffExecution || usePayoffQueue || includeExecutionSelector || includeExecutionSelectorQueue;
  const useEntryPayoff = includeEntryPayoff || payoffVxn || payoffFxRates || payoffNdxe || payoffOfr || payoffRelativeVol || includeSparsePolicy ||
    includeExtendedPayoff || includeCheckpointPayoff || includePayoffOverlap || includeMarginCalibration || includeSimilarPayoffs ||
    includeIndexTraining || payoffProxyInputs;
  const useReviewEntry = includeReviewEntry || includeReviewCutoff || reviewVxn || includeReviewPlacebo ||
    includeReviewRisk || includeReviewNormalized || includeReviewJoint || includeReviewRoundLags || includeReviewRoundAccess ||
    includeReviewNqBound || includeReviewContinuation;
  const cathayFull = useEntryPayoff || includeWalkForward || fitPayoffVariants || useReviewEntry ?
    daily(cathay, "2011-01-01", through) : null;
  const replay = (training, evaluation) => {
    const reference = replayStoppingRule(training, evaluation, direction, protocol, includeFrontier, monthlyDepthAt);
    return includeDepthConditioning ? { ...reference,
      depthConditioned: replayDepthStop(training, evaluation, direction, depthAt, protocol, reference) } : reference;
  };
  const paydays = Object.fromEntries(PAYDAYS.map((day) => {
    const first = makePlan(old, day), second = makePlan(main, day);
    const evaluation = Object.fromEntries(Object.entries(later).map(([key, rows]) => [key, makePlan(rows, day)]));
    return [day, { earlier: replay(first, { cathay2015to2019: second }),
      main: replay(second, evaluation),
      ...(includeWalkForward ? { walkForward: buildWalkForward({ day, cathay: cathayFull, through, direction, protocol, makePlan,
        paired: { cathay: later.cathayFrom2025, southern: later.southernFrom2025 } }) } : {}) }];
  }));
  const replayDaily = (vxn, includePathRisk = false) => Object.fromEntries(Object.entries({ cathay2015to2019: main, ...later }).map(([key, days]) => {
    const fits = Object.values(paydays).map((row) => row[key === "cathay2015to2019" ? "earlier" : "main"]);
    const vxnRanks = vxn ? vxnRankMap(days, market, vxn, days[0].date, days.at(-1).date) : null;
    return [key, scoreAllArrivals({ rows: days, fits, releaseLag, direction, depthAt, protocol, vxnRanks, priorMarketDateByDate, includePathRisk })];
  }));
  const allArrivals = includeAllArrivals || includeArrivalPathRisk ? replayDaily(null, includeArrivalPathRisk) : null;
  const vxnCheckpoints = checkpointVxn ? replayDaily(checkpointVxn) : null;
  const veto = (key, calibration, evaluation) => {
    const fits = Object.values(paydays).map((row) => row[key]);
    if (fits.some(({ status }) => status !== "trained")) throw new Error("Veto needs all five earlier direction fits");
    const table = voteForRelease(fits.map(({ model }) => model), 3);
    const parentTrainMark = fits.map(({ trainMark }) => trainMark).sort().at(-1);
    return replayWaitVeto({ parentTrainMark, calibration, evaluation, direction, depthAt, protocol,
      decide: (days) => releaseLag(days.map(direction), table) });
  };
  const waitVeto = includeWaitVeto ? { scope: "three_way_chronological_parent_calibration_and_test_same_underlying",
    first: veto("earlier", main, { cathay2020to2024: later.cathay2020to2024 }),
    second: veto("main", later.cathay2020to2024, { cathayFrom2025: later.cathayFrom2025, southernFrom2025: later.southernFrom2025 }) } : null;
  const payoffRanks = payoffVxn ? vxnRankMap(cathayFull, market, payoffVxn, cathayFull[0].date, through) : null;
  const relativeVolRanks = payoffRelativeVol ?
    relativeVolatilityRanks(cathayFull, market, payoffRelativeVol.vxn, payoffRelativeVol.vix, through) : null;
  const moves = payoffFxRates ? PUBLICATION_LAGS.map((lag) => fxMove(payoffFxRates, lag)) : null;
  // Prior close is already strictly before funding: lag 1 adds one more US session.
  const spreads = payoffNdxe ? [1, 0].map((lag) => breadthSpread(market, payoffNdxe, lag)) : null;
  const varianceFeatures = payoffRanks && includeVxnVariance ? varianceFeatureMaps(cathayFull, market, payoffVxn, payoffRanks) : null;
  const indexRows = includeIndexTraining || payoffProxyInputs
    ? daily(market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose })), "1995-01-01", through) : null;
  const payoffOptions = { protocol, market, vxnRanks: payoffRanks, relativeVolRanks, varianceFeatures, includeSparsePolicy, includeExtendedPayoff,
    includeCheckpointPayoff, includePayoffOverlap, includeMarginCalibration, includeSimilarPayoffs, includeYearGuard,
    indexTrainingRows: includeIndexTraining ? indexRows : null,
    trainingProxyMarks: payoffProxyInputs ? buildPayoffProxyMarks({ indexRows, ...payoffProxyInputs }) : null,
    ofrStress: payoffOfr ? ofrStressFeatureMaps(cathayFull, market, payoffOfr) : null,
    fxMoves: moves ? new Map(cathayFull.map((row) => [row.date, moves.map((move) => move(row))])) : null,
    breadthSpreads: spreads ? new Map(cathayFull.map((row) => [row.date, spreads.map((spread) => spread(row))])) : null };
  const entryPayoff = useEntryPayoff ?
    { scope: "historical_prior_close_payoff_prediction_alternative_single_lots",
    earlier: replayEntryPayoff({ training: old, evaluation: { cathay2015to2019: main }, ...payoffOptions }),
    main: replayEntryPayoff({ training: main, evaluation: later, ...payoffOptions }),
    annual: replayAnnualEntryPayoff({ cathay: cathayFull,
      paired: { cathay: later.cathayFrom2025, southern: later.southernFrom2025 }, through, ...payoffOptions }),
    ...(includeExtendedPayoff ? { extended: {
      earlier: replayExtendedPayoff({ training: old, evaluation: { cathay2015to2019: main }, market, protocol }),
      main: replayExtendedPayoff({ training: main, evaluation: later, market, protocol })
    } } : {}), ...(includeCheckpointPayoff ? { checkpoints: {
      earlier: replayCheckpointPayoff({ training: old, evaluation: { cathay2015to2019: main }, market, protocol }),
      main: replayCheckpointPayoff({ training: main, evaluation: later, market, protocol })
    } } : {}) } : null;
  let execution = null;
  if ((fitPayoffVariants || includeFirstFillChoice || useReviewEntry) && !executionTerms) {
    throw new Error("Payoff execution requires reviewed Southern terms");
  }
  if (executionTerms) {
    const fits = Object.values(paydays).map(({ main }) => main);
    if (fits.some(({ status, trainMark }) => status !== "trained" || trainMark >= executionTerms[0]?.from)) {
      throw new Error("The execution test cannot use fits from its evaluation years");
    }
    const rules = voteForRelease(fits.map(({ model }) => model), 3);
    let challengers, payoffTraining;
    if (fitPayoffVariants) {
      const featureAt = priorCloseFeatures(market);
      const fixed = fitEntryDecision(main, featureAt, protocol);
      const annual = Object.fromEntries(executionTerms.map(({ from }) => {
        const year = Number(from.slice(0, 4));
        const rows = cathayFull.filter(({ date }) => date >= `${year - 5}-01-01` && date < `${year}-01-01`);
        return [year, fitEntryDecision(rows, featureAt, protocol)];
      }));
      const annualFit = ({ date }) => annual[date.slice(0, 4)];
      challengers = { fixedFit: ([row]) => payoffDecision(fixed, row, featureAt),
        annualFit: ([row]) => payoffDecision(annualFit(row), row, featureAt),
        annualFitTenBps: ([row]) => payoffDecision(annualFit(row), row, featureAt, MIN_PREDICTED_EDGE_POINTS) };
      payoffTraining = { fixedThrough: fixed.trainingThrough, annualThrough: Object.fromEntries(Object.entries(annual)
        .map(([year, { trainingThrough }]) => [year, trainingThrough])) };
    }
    execution = replayShortExecution({ periods: executionTerms, market, nav: southern, protocol, through, includeFrontier: includeExecutionFrontier,
      challengers, includePayoffQueue: usePayoffQueue, includeTailSensitivity, includeQueueFrontier, frontierDepthAt: depthAt, includeFirstFillChoice,
      includeSelector: includeExecutionSelector,
      includeSelectorQueue: includeExecutionSelectorQueue,
      includeReviewEntry, includeReviewCutoff, reviewVxn, includeReviewPlacebo, includeReviewRisk, includeReviewNormalized, includeReviewJoint,
      includeReviewRoundLags, includeReviewRoundAccess, includeReviewNqBound, includeReviewContinuation,
      decide: (days) => releaseLag(days.map(direction), rules) });
    if (payoffTraining) execution.payoffTraining = payoffTraining;
  }
  const fixedProxyFit = proxyQueueTerms || proxyQueueHistoryNav ? fitProxyNarrowEntry({
    training: main, testFrom: later.cathay2020to2024[0].date, proxies: payoffOptions.trainingProxyMarks,
    featureAt: priorCloseFeatures(market), protocol, includeYearGuard: includeYearGuard && Boolean(proxyQueueTerms)
  }) : null;
  const proxyQueueHistory = proxyQueueHistoryNav ? auditProxyQueueHistory({ market, cathay, other: proxyQueueHistoryNav, protocol,
    fit: fixedProxyFit }) : null;
  let proxyQueue = null;
  if (proxyQueueTerms) {
    const featureAt = priorCloseFeatures(market);
    const fit = (training, testFrom) => fitProxyNarrowEntry({ training, testFrom, proxies: payoffOptions.trainingProxyMarks, featureAt, protocol });
    const fixed = fixedProxyFit;
    const annual = Object.fromEntries(proxyQueueTerms.map(({ from }) => {
      const year = Number(from.slice(0, 4));
      const annualStart = (year >= 2025 ? later.cathayFrom2025 : cathayFull).find(({ date }) => date.startsWith(String(year)))?.date;
      return [year, fit(cathayFull.filter(({ date }) => date >= `${year - 5}-01-01` && date < `${year}-01-01`), annualStart)];
    }));
    const candidates = {
      shortPrice: ([row]) => fixed.decide("ndx", row),
      shortTotalReturn: ([row]) => fixed.decide("xndx", row),
      shortTotalReturnTenBps: ([row]) => fixed.decide("xndx", row, MIN_PREDICTED_EDGE_POINTS),
      annualTotalReturn: ([row]) => annual[row.date.slice(0, 4)].decide("xndx", row)
    };
    if (includeYearGuard) {
      const byDate = new Map();
      const decide = (row) => {
        if (!byDate.has(row.date)) byDate.set(row.date, fixed.decideWithYearGuard(row));
        return byDate.get(row.date);
      };
      candidates.purgedTotalReturn = ([row]) => decide(row).unguarded;
      candidates.purgedTotalReturnYearGuard = ([row]) => decide(row).guarded;
    }
    const { rows } = continuousReplayRows(proxyQueueTerms, protocol, market, southern);
    const announced = configureCapacity(rows, protocol, "announced");
    const rules = voteForRelease(Object.values(paydays).map(({ main }) => main.model), 3);
    const queue = (from) => replayPayoffQueue({ rows: announced, from, protocol, sizes: [4000, 80000],
      challengers: candidates, direction: (days) => releaseLag(days.map(direction), rules), includeCancelOne: true });
    const stamp = ({ through, testFrom, matchedTrainingLots }) => ({ through, testFrom, matchedTrainingLots });
    proxyQueue = { fixedTraining: { ...stamp(fixed), ...(includeYearGuard ? { yearGuardTrainingLots: fixed.yearGuardTrainingLots } : {}) },
      annualTraining: Object.fromEntries(Object.entries(annual)
      .map(([year, trained]) => [year, stamp(trained)])), all: queue(proxyQueueTerms[0].from), recent: queue("2025-01-01") };
  }
  const { reviewEntry: southernReview, ...executionSummary } = execution ?? {};
  const ndxRows = () => attachShortWaitSignals(market.slice(2).filter(({ date }) => date <= through)
    .map(({ date, adjustedClose }) => ({ date, nav: adjustedClose, headroom: Infinity, minOrderCents: 100 })), market);
  const reviewOptions = { market, protocol, includeCutoff: includeReviewCutoff, vxn: reviewVxn, includePlacebo: includeReviewPlacebo,
    includeRisk: includeReviewRisk, includeNormalized: includeReviewNormalized, includeJoint: includeReviewJoint,
    includeRoundLags: includeReviewRoundLags, includeRoundAccess: includeReviewRoundAccess,
    includeNqBound: includeReviewNqBound, includeContinuation: includeReviewContinuation };
  const reviewEntry = useReviewEntry ? {
    ndxProxy: replayReviewEntries({ rows: ndxRows(), from: "1990-01-01", ...reviewOptions }),
    cathay: replayReviewEntries({ rows: cathayFull.map((row) => ({ ...row, headroom: row.netCapacityCents })), ...reviewOptions }),
    southern: southernReview
  } : null;
  return { scope: "historical_fixed_stopping_policy_no_prospective_evidence", through, maxWait: MAX_WAIT, minGroup: MIN_GROUP,
    ...(allArrivals ? { allArrivals } : {}),
    ...(vxnCheckpoints ? { vxnCheckpoints } : {}),
    ...(waitVeto ? { waitVeto } : {}),
    ...(entryPayoff ? { entryPayoff } : {}),
    ...(proxyQueue ? { proxyQueue } : {}),
    ...(proxyQueueHistory ? { proxyQueueHistory } : {}),
    ...(reviewEntry ? { reviewEntry } : {}),
    ...(execution ? { execution: executionSummary } : {}),
    trainingPeriods: { earlier: ["2011-01-01", "2014-12-31"], main: ["2015-01-01", "2019-12-31"] }, paydays };
}

module.exports = { buildSequentialStopStudy, fitStoppingRule, releaseLag, replayStoppingRule, scoreWalkForward, walkForwardGate };
