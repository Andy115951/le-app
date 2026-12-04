const { fillTrace } = require("./top-up-burst-study");
const { replaySouthernSharedQueue } = require("./qdii-southern-shared-queue");
const { recheckWaits } = require("./top-up-five-day-wait-recheck");
const { fitRelativeCheckpointYear, waitDecision } = require("./top-up-five-day-relative-fit");
const { matureQueuePlans } = require("./top-up-payoff-queue");
const { priorCloseFeatures } = require("./top-up-entry-payoff");
const { relativeVolatilityRanks } = require("./top-up-relative-volatility");
const { chronologicalDisjoint } = require("./top-up-relative-volatility-queue");
const { settledTraining, fitFixedDuration, scoreChronologicalDuration } = require("./top-up-five-day-chronological-control");
const { auditFillFriction } = require("./top-up-five-day-fill-friction");
const { auditFundedPathRisk } = require("./top-up-five-day-path-risk");
const { auditOpportunityCeiling } = require("./top-up-five-day-opportunity-ceiling");
const { trainingLots, fitDirectEntryYear, buildPrequentialForecasts, calibrateForecasts,
  evaluateDirectEntry } = require("./top-up-five-day-direct-entry");
const { auditFiveDayAccessStress } = require("./top-up-five-day-access-stress");
const { SPANS: ROBUST_SPANS, auditRobustCeiling } = require("./top-up-five-day-robust-ceiling");
const { FIVE_YEAR_START, auditSixtyMonthStudy } = require("./top-up-five-day-sixty-month");
const { policyPaths, auditTailSizing } = require("./top-up-five-day-tail-sizing");
const { auditStressTrained } = require("./top-up-five-day-stress-train");

const PAYDAYS = [1, 14, 28], POLICIES = ["price", "withRelative"], EPS = 1e-8;

function assignDurations(choices, original, { matchCashDelay = false, stateLimit = 200000 } = {}) {
  const allowed = [...new Set(original)].sort((a, b) => a - b);
  if (!allowed.length) return { status: "no_waits", assignments: "1", mean: 0, low: 0, high: 0 };
  const counts = allowed.map((lag) => original.filter((x) => lag === x).length);
  const target = choices.reduce((sum, row, i) => sum + row.get(original[i]).centDays, 0);
  const suffix = choices.reduceRight((out, row) => {
    const costs = allowed.map((lag) => row.get(lag).centDays);
    out.unshift([out[0][0] + Math.min(...costs), out[0][1] + Math.max(...costs)]);
    return out;
  }, [[0, 0]]);
  let states = new Map([["initial", { used: counts.map(() => 0), cash: 0, n: 1n, mean: 0, low: 0, high: 0 }]]);
  for (const [i, row] of choices.entries()) {
    const next = new Map();
    for (const state of states.values()) for (const [j, lag] of allowed.entries()) {
      if (state.used[j] >= counts[j]) continue;
      const { delta, centDays } = row.get(lag);
      const cash = matchCashDelay ? state.cash + centDays : 0, [min, max] = suffix[i + 1];
      if (matchCashDelay && (cash + min > target || cash + max < target)) continue;
      const used = state.used.slice();
      used[j]++;
      const key = used.join(",") + ";" + cash;
      const acc = next.get(key), low = state.low + delta, high = state.high + delta, mean = state.mean + delta;
      if (!acc) next.set(key, { used, cash, n: state.n, low, high, mean });
      else {
        acc.n += state.n;
        acc.mean += (mean - acc.mean) * (Number(state.n) / Number(acc.n));
        acc.low = Math.min(acc.low, low);
        acc.high = Math.max(acc.high, high);
      }
      if (next.size > stateLimit) return { status: "complexity_limit" };
    }
    states = next;
  }
  if (states.size !== 1) throw new Error("The observed assignment must be feasible under its own exact control");
  const { n, mean, low, high } = states.values().next().value;
  return { status: "exact", assignments: String(n), mean, low, high };
}

function auditDurationSelection({ rows, deposits, endIndex, budgetCents, protocol, releases }) {
  const replay = replaySouthernSharedQueue({ rows: rows.slice(0, endIndex + 1), deposits, budgetCents, protocol, trackIsolation: false,
    policies: ["earliest", "model"], resolveLag: (policy, i) => policy === "earliest" ? 0 : releases[i] });
  if (!replay.fullyMatched) return { status: "unmatched_principal" };
  const active = [...new Set(releases.filter(Boolean))], choices = [], original = [];
  const mark = rows[endIndex].nav;
  let baseline = 0, observed = 0, centDays = 0;
  for (const [i, { index }] of deposits.entries()) {
    const stop = deposits[i + 1]?.index ?? endIndex + 1;
    const plan = rows.slice(index, stop).map((row, j) => ({ ...row, i: j, deposit: j === 0 }));
    const test = (lag) => {
      const trace = fillTrace(plan, budgetCents, protocol, [lag]);
      return trace.invested === budgetCents ? { value: trace.markedFundCents * mark / plan.at(-1).nav,
        centDays: trace.amounts.reduce((sum, n, j) => sum + n * j, 0) } : null;
    };
    const earliest = test(0), possible = releases[i] ? active.map((lag) => [lag, test(lag)]) : [];
    if (!earliest || possible.some(([, row]) => !row)) return { status: "nonseparable_duration_assignments" };
    baseline += earliest.value;
    if (releases[i]) {
      const valued = new Map(possible.map(([lag, row]) =>
        [lag, { delta: row.value - earliest.value, centDays: row.centDays }]));
      const actual = valued.get(releases[i]);
      observed += actual.delta;
      centDays += actual.centDays - earliest.centDays;
      choices.push(valued);
      original.push(releases[i]);
    }
  }
  if (Math.abs(baseline - replay.policies.earliest.queuedValueCents) > EPS * baseline ||
      Math.abs(baseline + observed - replay.policies.model.queuedValueCents) > EPS * baseline) {
    throw new Error("Every original path must reproduce the full shared queue");
  }
  const pct = (value) => 100 * value / baseline;
  const summarize = (result) => Number.isFinite(result.mean) ? {
    status: result.status, assignments: result.assignments, meanPercent: pct(result.mean), minPercent: pct(result.low),
    maxPercent: pct(result.high), modelVsMeanPoints: pct(observed - result.mean),
    modelVsBestPoints: pct(observed - result.high)
  } : result;
  return { status: "priced", observedPercent: pct(observed), activeMonths: original.length,
    releaseCounts: Array.from({ length: 5 }, (_, i) => original.filter((lag) => lag === i + 1).length),
    extraCashDelayDealingDays: centDays / (deposits.length * budgetCents),
    durationOnly: summarize(assignDurations(choices, original)),
    durationAndCashDelay: summarize(assignDurations(choices, original, { matchCashDelay: true })) };
}

function pairedFeatures(rows, market, vxn, vix) {
  const ranks = relativeVolatilityRanks(rows, market, vxn, vix, rows.at(-1).date);
  const priceAt = priorCloseFeatures(market);
  return new Map(rows.map((row) => {
    const absolute = ranks.raw.get(row.date), relative = ranks.relative.get(row.date);
    if (![absolute, relative].every((a) => a?.length === 2 && a.every(Number.isFinite))) return [row.date, null];
    const price = priceAt(row);
    return [row.date, { price, withRelative: [...price, absolute[0], relative[0]] }];
  }));
}

function compareIncrement(outcomes) {
  const [control, candidate] = POLICIES.map((key) => outcomes[key]);
  const a = control.durationAndCashDelay?.meanPercent, b = candidate.durationAndCashDelay?.meanPercent;
  if (![a, b, control.observedPercent, candidate.observedPercent].every(Number.isFinite)) return null;
  const observedPoints = candidate.observedPercent - control.observedPercent, durationMixPoints = b - a;
  return { observedPoints, durationMixPoints, residualSelectionPoints: observedPoints - durationMixPoints };
}

function earlierCathayBlocks(months, rows, transferFrom) {
  const cutoffs = ["2020-01-01", transferFrom];
  return [2016, 2020].map((start, i) => {
    const block = months.filter(({ start: date }) => date >= `${start}-01-01` && date <= `${start + 3}-10-01`);
    if (block.length !== 46 ||
        block.some(({ start: date }, j) => date !== new Date(Date.UTC(start, j, 1)).toISOString().slice(0, 10)) ||
        !rows[block.at(-1).markIndex] || rows[block.at(-1).markIndex].date >= cutoffs[i]) {
      throw new Error("The early Cathay control requires both 46-month blocks with nonoverlapping settlement");
    }
    return block;
  });
}

function auditFiveDayDurationSelection({ training, transfer, vxn, vix, protocol, budgets = [4000, 80000], includeChronological = false,
  includeFriction = false, includeRisk = false, includeEarlierCathay = false, includeCeiling = false, includeDirectEntry = false,
  includeDirectCalibration = false, includeAccessStress = false, includeRobustCeiling = false, includeFiveYear = false,
  includeTailSizing = false, includeStressTrained = false }) {
  if (includeDirectCalibration && !includeDirectEntry) throw new Error("Direct calibration requires direct entry");
  if (includeTailSizing && !includeFiveYear) throw new Error("Tail sizing requires the five-year Cathay control");
  if (includeStressTrained && !includeFiveYear) throw new Error("Stress training requires the five-year Cathay control");
  const windows = (input) => matureQueuePlans(input.rows, input.from, protocol.waitSessions);
  const southernFeatures = pairedFeatures(transfer.rows, transfer.market, vxn, vix);
  const cathayFeatures = includeChronological || includeEarlierCathay || includeDirectEntry || includeFiveYear ?
    pairedFeatures(training.rows, training.market, vxn, vix) : null;
  const cathayMonths = cathayFeatures ? windows(training) : [];
  const earlier = includeEarlierCathay ? earlierCathayBlocks(cathayMonths, training.rows, transfer.from) : [];
  return { scope: "retrospective_same_duration_and_exposure_controls_not_significance_or_adoption",
    outcomes: budgets.map((budgetCents) => {
      const months = windows(transfer);
      const years = [...new Set(months.flatMap(({ deposits }) => deposits.map(({ date }) => Number(date.slice(0, 4)))))];
      const fitYears = new Set(years);
      if (includeChronological) years.forEach((year) => { for (let i = 1; i <= 5; i++) fitYears.add(year - i); });
      for (const block of earlier) for (const { deposits } of block) for (const { date } of deposits) fitYears.add(Number(date.slice(0, 4)));
      if (includeFiveYear) for (const { start, deposits } of cathayMonths) if (start >= FIVE_YEAR_START) {
        for (const { date } of deposits) fitYears.add(Number(date.slice(0, 4)));
      }
      const models = new Map([...fitYears].map((year) => [year, fitRelativeCheckpointYear({ ...training, vxn, vix, year, budgetCents, protocol })]));
      const directLots = includeDirectEntry || includeFiveYear ?
        trainingLots(training.rows, cathayMonths, cathayFeatures, budgetCents, protocol) : null;
      const directBooks = directLots && new Map([...fitYears].map((year) => [year, fitDirectEntryYear(directLots, year)]));
      const directForecasts = includeDirectCalibration ? buildPrequentialForecasts(directLots) : null;
      const directCalibration = directForecasts && new Map([...fitYears].map((year) => [year, calibrateForecasts(directForecasts, year)]));
      const fitAt = (date) => models.get(Number(date.slice(0, 4)));
      const signals = (rows, deposits, features, policy) => {
        const initial = deposits.map(({ date }) => waitDecision("withRelative", features.get(date), fitAt(date).initial));
        return recheckWaits(rows, deposits, initial, ({ date }, original, offset) =>
          waitDecision(policy, features.get(date), fitAt(original.date).checkpoints[offset - 1]) > 0).lags;
      };
      const paths = (rows, features, deposits) => policyPaths({ rows, features, deposits, checkpointAt: fitAt,
        directAt: (date) => directBooks.get(Number(date.slice(0, 4))) });
      const fiveYear = includeFiveYear && auditSixtyMonthStudy({ rows: training.rows, months: cathayMonths, before: transfer.from,
        budgetCents, protocol, buildLags: (deposits) => paths(training.rows, cathayFeatures, deposits) });
      const calibrate = (j, policy, year) => {
        const eligible = settledTraining(cathayMonths, training.rows, year);
        const deposits = eligible.map(({ deposits: funded }) => funded[j]);
        const endIndex = eligible.at(-1)?.markIndex;
        const fitted = deposits.length ? fitFixedDuration({ rows: training.rows, deposits, endIndex, budgetCents, protocol,
          signalLags: signals(training.rows, deposits, cathayFeatures, policy) }) : { status: "no_settled_training" };
        return { ...fitted, months: eligible.length, lastUsableOn: training.rows[endIndex + 2]?.date ?? null };
      };
      const calibration = includeChronological && new Map(PAYDAYS.map((day, j) => [day, Object.fromEntries(POLICIES.map((policy) =>
        [policy, new Map(years.map((year) => [year, calibrate(j, policy, year)]))]))]));
      const review = (block, rows = transfer.rows, features = southernFeatures, controls = calibration, fullDiagnostics = false) =>
        ({ from: block[0].start, mark: rows[block.at(-1).markIndex].date,
        paydays: Object.fromEntries(PAYDAYS.map((day, j) => {
          const deposits = block.map(({ deposits: funded }) => funded[j]);
          const input = { rows, deposits, endIndex: block.at(-1).markIndex, budgetCents, protocol };
          const releasesByPolicy = Object.fromEntries(POLICIES.map((policy) => [policy, signals(rows, deposits, features, policy)]));
          const outcomes = Object.fromEntries(POLICIES.map((policy) => {
            const releases = releasesByPolicy[policy];
            return [policy, { ...auditDurationSelection({ ...input, releases }),
              ...(controls ? { chronological: scoreChronologicalDuration({ ...input, signalLags: releases }, controls.get(day)[policy]) } : {}) }];
          }));
          const fixed = controls && deposits.map(({ date }, i) => releasesByPolicy.withRelative[i] ?
            controls.get(day).withRelative.get(Number(date.slice(0, 4)))?.lag : 0);
          const strategies = { ...releasesByPolicy, ...(fixed && fixed.every(Number.isInteger) ? { fixed } : {}) };
          return [day, { ...outcomes, relativeIncrement: compareIncrement(outcomes),
            ...(includeFriction ? { friction: auditFillFriction({ ...input, strategies }) } : {}),
            ...(includeRisk ? { pathRisk: auditFundedPathRisk({ ...input, strategies }) } : {}),
            ...(includeCeiling ? { opportunity: auditOpportunityCeiling({ ...input, releases: releasesByPolicy.withRelative }) } : {}),
            ...(fullDiagnostics && includeAccessStress ? { accessStress: auditFiveDayAccessStress({ ...input, strategies: releasesByPolicy }) } : {}),
            ...(includeRobustCeiling ? { robustCeiling: auditRobustCeiling(input, { onlyThreshold: !fullDiagnostics }) } : {}),
            ...(includeDirectEntry ? { directEntry: evaluateDirectEntry({ ...input, features, releasesByPolicy,
              books: directBooks, calibration: directCalibration }) } : {}) }];
        })) });
      if (!months.length) throw new Error("No complete Southern I funding month with a common mark");
      const full = review(months, transfer.rows, southernFeatures, calibration, includeAccessStress || includeRobustCeiling);
      const rolling = months.flatMap((_, i) => months.length - i >= 12 ? [review(months.slice(i, i + 12))] : []);
      const summarize = (blocks) => {
        const matched = blocks.filter(({ paydays }) => Object.values(paydays).every(({ relativeIncrement }) => relativeIncrement !== null));
        const chronological = calibration ? blocks.filter(({ paydays }) =>
          Object.values(paydays).every(({ withRelative: { chronological: c } }) => c.status === "priced")) : null;
        const riskMatches = includeRisk ? blocks.filter(({ paydays }) =>
          Object.values(paydays).every(({ pathRisk }) => pathRisk.status === "priced")) : null;
        const ceilingMatches = includeCeiling ? blocks.filter(({ paydays }) =>
          Object.values(paydays).every(({ opportunity }) => opportunity.status === "exact_historical_future_knowledge_ceiling")) : null;
        const directMatches = includeDirectEntry ? blocks.filter(({ paydays }) =>
          Object.values(paydays).every(({ directEntry }) => directEntry.status === "priced")) : null;
        return { windows: blocks.length, matched: matched.length,
          allLanesBeatBlindMean: matched.filter(({ paydays }) => Object.values(paydays).every(({ withRelative }) =>
            withRelative.durationAndCashDelay.modelVsMeanPoints > EPS)).length,
          allLanesPositiveResidualIncrement: matched.filter(({ paydays }) => Object.values(paydays).every(({ relativeIncrement }) =>
            relativeIncrement.residualSelectionPoints > EPS)).length,
          allLanesBeatEarliestAndBlindMean: matched.filter(({ paydays }) => Object.values(paydays).every(({ withRelative }) =>
            withRelative.observedPercent > EPS && withRelative.durationAndCashDelay.modelVsMeanPoints > EPS)).length,
          ...(chronological ? { chronologicalMatched: chronological.length,
            allLanesBeatEarliestAndChronologicalControl: chronological.filter(({ paydays }) =>
            Object.values(paydays).every(({ withRelative: { chronological: c } }) =>
              c.modelVsEarliestPercent > EPS && c.modelVsFixedPoints > EPS)).length } : {}),
          ...(includeFriction ? { allLanesAheadAfterFriction: [0, 5, 10, 25, 50].map((bps) => ({
            bps, windows: blocks.filter(({ paydays }) => Object.values(paydays).every(({ friction }) =>
              friction.status === "priced" && friction.results.withRelative.edgeVsEarliest.find((edge) => edge.bps === bps).edgePercent > EPS)).length
          })) } : {}),
          ...(riskMatches ? { pathRisk: { matched: riskMatches.length,
            byCost: [0, 10].map((movedFillBps) => {
              const passes = (f) => riskMatches.filter(({ paydays }) => Object.values(paydays).every(({ pathRisk }) =>
                f(pathRisk.outcomes.find((row) => row.movedFillBps === movedFillBps)))).length;
              return { movedFillBps, fewerLossesAllLanes: passes(({ versusEarliest }) => versusEarliest.withRelative.drawdownReductionPoints > EPS),
                higherValueAndLowerDrawdownAllLanes: passes(({ versusEarliest }) =>
                  versusEarliest.withRelative.terminalPoints > EPS && versusEarliest.withRelative.drawdownReductionPoints > EPS) };
            })
          } } : {}),
          ...(ceilingMatches ? { opportunity: { matched: ceilingMatches.length, atTenBps: Object.fromEntries(
            ["releaseOnly", "allowCancel", "allFundingMonths"].map((key) => [key,
              ceilingMatches.filter(({ paydays }) => Object.values(paydays).every(({ opportunity }) =>
                opportunity.byCost.find(({ bps }) => bps === 10).ceilingsPercent[key] + EPS >= protocol.minRelativeEdgePercent)).length]))
          } } : {}),
          ...(directMatches ? { directEntry: { matched: directMatches.length, outcomes: Object.fromEntries(
            ["priceDirect", "volDirect", "volAmongOriginal", "volDirectWithMargin"].map((key) => {
              const passes = (f) => directMatches.filter(({ paydays }) => Object.values(paydays).every(({ directEntry: d }) =>
                f(d.outcomes[key], d.originalCheckpointPercent, d.outcomes.priceDirect.edgePercent))).length;
              return [key, { allLanesBeatEarliest: passes(({ edgePercent }) => edgePercent > EPS),
                allLanesBeatEarliestAndCheckpoint: passes(({ edgePercent }, checkpoint) => edgePercent > Math.max(0, checkpoint) + EPS),
                allLanesBeatEarliestAndPrice: passes(({ edgePercent }, _, price) => edgePercent > Math.max(0, price) + EPS),
                allLanesBeatEarliestAfterReversion: passes(({ worstAtMostOneReversionPercent }) => worstAtMostOneReversionPercent > EPS),
                allLanesMeetIllustrativeEdge: passes(({ edgePercent }) => edgePercent + EPS >= protocol.minRelativeEdgePercent) }];
            }))
          } } : {}),
          ...(includeRobustCeiling ? { robustCeiling: ROBUST_SPANS.map((span, i) => {
            const matched = blocks.filter(({ paydays }) => Object.values(paydays).every(({ robustCeiling }) =>
              robustCeiling[i].status === "local_outage_historical_ceiling"));
            return { span, matched: matched.length, allLanesMeetIllustrativeEdge: Object.fromEntries(["threeWaits", "allMonths"]
              .map((key) => [key, matched.filter(({ paydays }) => Object.values(paydays).every(({ robustCeiling }) =>
                robustCeiling[i].menus[key].meetsIllustrativeEdge)).length])) };
          }) } : {}),
          ...(directCalibration ? { directCalibration: Object.fromEntries(["priceCalibrated", "volCalibrated"].map((key) => {
            const matched = blocks.filter(({ paydays }) => Object.values(paydays).every(({ directEntry }) =>
              directEntry.calibration?.status === "priced"));
            const passes = (f) => matched.filter(({ paydays }) => Object.values(paydays).every(({ directEntry }) =>
              f(directEntry.calibration.outcomes[key]))).length;
            return [key, { matched: matched.length, allLanesWait: passes(({ waitMonths }) => waitMonths > 0),
              allLanesBeatEarliest: passes(({ edgePercent }) => edgePercent > EPS),
              allLanesBeatEarliestAfterReversion: passes(({ worstAtMostOneReversionPercent }) => worstAtMostOneReversionPercent > EPS) }];
          })) } : {}) };
      };
      return { budgetCents, months: months.length, markDate: full.mark, paydays: full.paydays,
        ...(includeEarlierCathay ? { earlierCathay: earlier.map((block) => ({ ...review(block, training.rows, cathayFeatures, null, includeAccessStress || includeRobustCeiling),
          months: block.length, capacity: "modeled_cny_200_not_historical_cap" })) } : {}),
        ...(calibration ? { calibration: Object.fromEntries([...calibration].map(([d, strategies]) => [d, Object.fromEntries(
          Object.entries(strategies).map(([key, byYear]) => [key, Object.fromEntries(byYear)]))])) } : {}),
        ...(directCalibration ? { directCalibration: Object.fromEntries(directCalibration) } : {}),
        oneYear: { rolling: summarize(rolling), disjoint: summarize(chronologicalDisjoint(rolling)) },
        ...(fiveYear ? { fiveYearCathay: fiveYear } : {}),
        ...(includeStressTrained ? { stressTraining: auditStressTrained({ training, transfer, cathayMonths, southernMonths: months,
          cathayFeatures, southernFeatures, budgetCents, protocol }) } : {}),
        ...(includeTailSizing ? { tailSizing: auditTailSizing({ training, transfer, cathayMonths, southernMonths: months, cathayFeatures,
          southernFeatures, budgetCents, protocol, vxn, vix, halfSizedStudy: fiveYear, halfSizedPlans: paths }) } : {}) };
    }) };
}

module.exports = { assignDurations, auditDurationSelection, auditFiveDayDurationSelection, compareIncrement, earlierCathayBlocks };
