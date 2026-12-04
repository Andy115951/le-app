const { alignReviewEntries, alignReviewSignals } = require("./top-up-review-entry");
const { scanDrawdown } = require("./top-up-trend-study");
const { traceReviewAccess } = require("./top-up-review-round-access");
const { costExposure, netEdge } = require("./top-up-joint-friction");
const { auditStageMix } = require("./top-up-review-stage-mix");
const { auditStageRisk, markFundedRound } = require("./top-up-review-stage-risk");
const { auditStageRiskMix } = require("./top-up-review-stage-risk-mix");
const { makeStageSplitMenu, auditStageSplitMenu } = require("./top-up-review-stage-splits");
const { auditStageDistribution } = require("./top-up-review-stage-distribution");
const { exactStageDelayPaths, summarizeStageDelayBounds } = require("./top-up-review-stage-delay-bound");
const { stageFillSignalPaths, auditStageFillSignal, FILL_MENU } = require("./top-up-review-stage-fill-signal");
const { withStageFxStates, auditStageFx, FX_MENU } = require("./top-up-review-stage-fx");
const { withNextCapacityFloor, auditStageHeadroom, HEADROOM_MENU } = require("./top-up-review-stage-headroom");
const { withVxnRanks, auditFillVxn, VXN_MENU } = require("./top-up-review-stage-fill-vxn");
const { realizedRankAnnotator, auditRealizedFill, RV_MENU } = require("./top-up-review-stage-fill-realized");
const { rankPlaceboPaths, auditRankPlacebo } = require("./top-up-review-stage-fill-placebo");
const { auditStageModelMix } = require("./top-up-review-stage-model-mix");
const { analogReviewSignals, ANALOG_THRESHOLDS } = require("./top-up-review-stage-analogs");
const { hypotheticalHeadroom } = require("./top-up-capacity-training-labels");
const { GRID, auditQuotaGrid, expandedQuotaTraining } = require("./top-up-review-stage-quota-grid");
const { CAP: LOT_GRID_CAP, LOT_GRID, auditLotGrid } = require("./top-up-review-stage-lot-grid");
const { attachShortWaitSignals } = require("./top-up-short-wait");

const CUT = "2015-01-01", EPS = 1e-8, PREMIUM = 10, MIN_CALIBRATION_ROUNDS = 4;
const MODES = ["fixed", "dropOnly", "dropLinked"], DAYS = [0, 1, 2, 3, 4, 5];
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

const MENU = DAYS.flatMap((shallow) => DAYS.flatMap((deep) => MODES
  .filter((mode) => shallow || deep || mode === "fixed")
  .map((mode) => ({ id: `${mode}:${shallow}:${deep}`, mode, shallow, deep }))))
  .sort((a, b) => a.shallow + a.deep - b.shallow - b.deep || MODES.indexOf(a.mode) - MODES.indexOf(b.mode));

const combinedFillMenu = () => [...new Map([...HEADROOM_MENU, ...FILL_MENU, ...FX_MENU, ...RV_MENU]
  .map((rule) => [rule.id, rule])).values()];

function stageLags(policy, arrivals, flags) {
  const lags = arrivals.map(({ level }, i) => policy.mode === "fixed" || flags[i] ?
    (level === 15 ? policy.shallow : policy.deep) : 0);
  if (policy.mode === "dropLinked" && arrivals.length === 2 && arrivals[0].level === 15 && arrivals[1].level === 20) {
    lags[0] = Math.min(lags[0], arrivals[1].index - arrivals[0].index);
  }
  return lags;
}

function episodeMenu(rows, reviews, protocol, lot, includeRisk, menu, includeCosts, allowPartial) {
  const mark = reviews.at(-1).index + protocol.waitSessions;
  if (!rows[mark]) return { status: "awaiting_mark" };
  const patterns = reviews.length === 1 ? [[0], [1]] : [[0, 0], [0, 1], [1, 0], [1, 1]];
  const original = reviews.map(({ index }) => rows[index].bucket === "drop");
  const principal = lot * reviews.length;
  const laneBaselineUnits = [];
  const scenarios = patterns.flatMap((offsets) => {
    const arrivals = reviews.map((row, i) => ({ ...row, index: row.index + offsets[i] }));
    const span = rows.slice(arrivals[0].index, mark + 1);
    const replay = (lags, percents) => traceReviewAccess(span, arrivals, lot, protocol, lags, percents);
    const base = replay(reviews.map(() => 0));
    const units = span.reduce((sum, row, i) => sum + base.amounts[i] / row.nav, 0);
    laneBaselineUnits.push(units, units);
    const baselineRisk = includeRisk && base.invested === principal ?
      markFundedRound(span, arrivals, lot, protocol.purchaseFeeBps, base.amounts, base.amounts, PREMIUM) : null;
    const cache = new Map();
    const score = (lags, percents) => {
      const key = lags.map((lag, i) => lag ? `${lag}:${percents?.[i] ?? protocol.reservePercent}` : 0).join(",");
      if (!cache.has(key)) {
        const alt = replay(lags, percents);
        if (base.invested !== principal || alt.invested !== principal) { cache.set(key, null); return null; }
        const { earliestUnits, candidateUnits, movedUnits } = costExposure([span.map(({ date, nav }, i) =>
          ({ date, nav, earliestCents: base.amounts[i], candidateCents: alt.amounts[i] }))]);
        const gross = 100 * (candidateUnits / earliestUnits - 1), exposure = movedUnits / earliestUnits;
        const edge = netEdge(gross, exposure, 0, PREMIUM, 0);
        const cost = includeCosts ? { cost: [gross, exposure] } : {};
        if (!includeRisk) cache.set(key, { edge, ...cost });
        else {
          const trace = markFundedRound(span, arrivals, lot, protocol.purchaseFeeBps, alt.amounts, base.amounts, PREMIUM);
          if (Math.abs(100 * (trace.value / baselineRisk.value - 1) - edge) > EPS) {
            throw new Error("The risk path must reproduce the same endpoint and cost");
          }
          cache.set(key, { edge, ...cost, earlyLoss: trace.earlyWorst - baselineRisk.earlyWorst, fullLoss: trace.fullWorst - baselineRisk.fullWorst });
        }
      }
      return cache.get(key);
    };
    const refreshed = arrivals.map(({ index }) => rows[index].bucket === "drop");
    return [original, refreshed].map((flags) => Object.fromEntries(menu.map((policy) => [
      policy.id, score(stageLags(policy, arrivals, flags), policy.reserve &&
        arrivals.map(({ level }) => policy.reserve[level]))
    ])));
  });
  if (scenarios.some((row) => allowPartial ? !Number.isFinite(row[menu[0].id]?.edge) :
    Object.values(row).some((result) => !Number.isFinite(result?.edge)))) return { status: "unmatched_principal" };
  const lanes = scenarios.map((row) => Object.fromEntries(Object.entries(row).map(([id, score]) => [id, score?.edge ?? null])));
  return { status: "matched", mark: rows[mark].date, lanes, laneBaselineUnits, fundedPrincipalCents: principal,
    ...(includeCosts ? { costLanes: scenarios.map((row) => Object.fromEntries(
      Object.entries(row).map(([id, { cost }]) => [id, cost]))) } : {}),
    choices: Object.fromEntries(menu.map(({ id }) => {
      const values = lanes.map((row) => row[id]);
      return [id, values.every(Number.isFinite) ? { timely: values[0], weakest: Math.min(...values) } : null];
    })),
    ...(includeRisk ? { riskLanes: { terminal: lanes, ...Object.fromEntries(["early", "full"].map((metric) => [metric,
      scenarios.map((row) => Object.fromEntries(MENU.map(({ id }) => [id, row[id][metric + "Loss"]])))])) },
    risk: Object.fromEntries(menu.map(({ id }) => [id, {
      earlyLoss: Math.min(...scenarios.map((row) => row[id].earlyLoss)),
      fullLoss: Math.min(...scenarios.map((row) => row[id].fullLoss))
    }])) } : {}) };
}

function scoreRounds(cases, id) {
  if (!cases.length) return null;
  const path = cases.map(({ choices }) => choices[id]);
  const edges = path.map(({ weakest }) => weakest);
  const omissions = edges.length > 1 ? edges.map((_, i) => mean(edges.filter((__, j) => i !== j))) : [];
  return { episodes: edges.length, timelyPercent: mean(path.map(({ timely }) => timely)),
    weakestPercent: mean(edges), weakestLeaveOneRoundOutPercent: omissions.length ? Math.min(...omissions) : null,
    winningRounds: edges.filter((edge) => edge > EPS).length };
}

function fitStageRounds(cases, hurdle) {
  if (cases.length < MIN_CALIBRATION_ROUNDS) return { status: "insufficient_settled_rounds", ...MENU[0] };
  let best = MENU[0], bestEdge = 0;
  for (const policy of MENU.slice(1)) {
    const edge = scoreRounds(cases, policy.id)[hurdle];
    if (edge > bestEdge + EPS) { best = policy; bestEdge = edge; }
  }
  return { status: "selected", ...best, fitEdgePercent: bestEdge };
}

function stageCases(rows, market, protocol, lot, from, includeRisk, menu = MENU, includeDelayBounds = false,
  fillMenu = null, includeRankPlacebo = false, signalOverrides = null, includeCosts = false, allowPartial = false) {
  const listed = (signalOverrides ? alignReviewSignals(rows, signalOverrides) : alignReviewEntries(rows, market, "rolling252"))
    .filter(({ date }) => date >= from);
  const rounds = new Map();
  for (const review of listed) {
    if (!rounds.has(review.episode)) rounds.set(review.episode, []);
    rounds.get(review.episode).push(review);
  }
  if ([...rounds.values()].some((reviews) => reviews.length > 2 ||
      reviews.length === 2 && (reviews[0].level !== 15 || reviews[1].level !== 20))) {
    throw new Error("A stage fit needs at most one funded review per stage in each round");
  }
  return [...rounds].map(([episode, reviews]) => {
    const mark = reviews.at(-1).index + protocol.waitSessions;
    return {
      episode, from: reviews[0].date, stages: reviews.map(({ level }) => level),
      firstTrigger: reviews[0].triggerDate,
      reviewIdentity: reviews.map(({ level, triggerDate }) => `${level}:${triggerDate}`).join("|"),
      entries: reviews.map(({ date }) => date), ...episodeMenu(rows, reviews, protocol, lot, includeRisk, menu, includeCosts, allowPartial),
      ...(includeDelayBounds && rows[mark] ? { delayPaths: exactStageDelayPaths(rows, reviews, mark, lot, protocol, PREMIUM) } : {}),
      ...(fillMenu && rows[mark] ? { fillSignalPaths: stageFillSignalPaths(rows, reviews, mark, lot, protocol, PREMIUM, fillMenu) } : {}),
      ...(includeRankPlacebo && rows[mark] ? { rankPlacebos: rankPlaceboPaths(rows, reviews, mark, lot, protocol, PREMIUM) } : {})
    };
  });
}

function buildStageFit({ market, trainingRows, evaluation, protocol, lot, includeMix = false, includeRisk = false,
  includeRiskMix = false, includeSplits = false, includeDistribution = false, includeDelayBounds = false,
  includeFillSignal = false, fxRates = null, includeFxWalk = false, headroomTerms = null, fillVxnInput = null,
  includeRealizedFill = false, includeRankPlacebo = false, includeModelMix = false, includeRoutedMix = false,
  includeTerminalFrontier = false, includeTerminalWalk = false, includeAnalogs = false, includeSearchLuck = false,
  includeUnitWeights = false, includeUnitFriction = false, includeQuotaGrid = false }) {
  includeRisk ||= includeRiskMix;
  const learnedMarket = market.filter(({ date }) => date < CUT);
  const learnedRows = trainingRows.filter(({ date }) => date < CUT);
  const activeAtCutoff = scanDrawdown(learnedMarket, "rolling252").at(-1)?.episode;
  const fits = stageCases(learnedRows, learnedMarket, protocol, lot, "1990-01-01", includeRisk);
  const eligible = fits.filter(({ episode, status }) => episode !== activeAtCutoff && status === "matched");
  const goals = ["timelyPercent", "weakestPercent", "weakestLeaveOneRoundOutPercent"];
  const choices = Object.fromEntries(goals.map((goal) => [goal, fitStageRounds(eligible, goal)]));
  const cohorts = Object.fromEntries(Object.entries(evaluation).map(([key, rows]) => [key,
    stageCases(rows, market, protocol, lot, CUT, includeRisk).filter(({ episode }) => !activeAtCutoff || episode !== activeAtCutoff)]));
  const holdouts = Object.fromEntries(Object.entries(cohorts).map(([key, cases]) => {
    const scored = cases.filter(({ status }) => status === "matched");
    return [key, { episodes: scored.length, twoStageEpisodes: scored.filter(({ stages }) => stages.length === 2).length,
      excluded: cases.filter(({ status }) => status !== "matched").map(({ episode, status }) => ({ episode, status })),
      frozen: Object.fromEntries(Object.entries(choices).map(([goal, policy]) => [goal, scoreRounds(scored, policy.id)])),
      hindsight: goals.slice(0, 2).map((goal) => {
        if (!scored.length) return { goal, outcome: null };
        const best = MENU.reduce((result, candidate) => {
          const score = scoreRounds(scored, candidate.id)[goal];
          return score > result.percent + EPS ? { policy: candidate.id, percent: score } : result;
        }, { policy: MENU[0].id, percent: 0 });
        return { goal, outcome: best };
      }) }];
  }));
  const across = (sets, goal) => {
    const qualified = sets.map((samples) => samples.filter(({ status }) => status === "matched"));
    if (!qualified.length || qualified.some((samples) => samples.length < (goal === "weakestLeaveOneRoundOutPercent" ? 2 : 1))) {
      return null;
    }
    return MENU.reduce((best, candidate) => {
      const percent = Math.min(...qualified.map((samples) => scoreRounds(samples, candidate.id)[goal]));
      return percent > best.percent + EPS ? { policy: candidate.id, percent } : best;
    }, { policy: MENU[0].id, percent: 0 });
  };
  const beforeSouth = Object.entries(cohorts).filter(([key]) => key !== "southern").map(([, rows]) => rows);
  const expanded = (includeSplits || includeDistribution) && (() => {
    const menu = makeStageSplitMenu(MENU);
    const train = stageCases(learnedRows, learnedMarket, protocol, lot, "1990-01-01", false, menu)
      .filter(({ episode }) => episode !== activeAtCutoff);
    const later = Object.fromEntries(Object.entries(evaluation).map(([key, rows]) => [key,
      stageCases(rows, market, protocol, lot, CUT, false, menu).filter(({ episode }) => episode !== activeAtCutoff)]));
    return {
      ...(includeSplits ? { splits: auditStageSplitMenu(menu, train, later,
        { training: eligible, holdouts: cohorts }, protocol.reservePercent) } : {}),
      ...(includeDistribution ? { distribution: auditStageDistribution(menu, train, later) } : {})
    };
  })();
  const delayBounds = includeDelayBounds && (() => {
    const replay = (rows, prices, from) => summarizeStageDelayBounds(stageCases(rows, prices, protocol, lot, from,
      false, [MENU[0]], true).filter(({ episode }) => episode !== activeAtCutoff));
    return { scope: "clairvoyant_delay_each_earliest_cent_cutoff_path_known_not_a_policy",
      calibration: replay(learnedRows, learnedMarket, "1990-01-01"),
      holdouts: Object.fromEntries(Object.entries(evaluation).map(([key, rows]) => [key, replay(rows, market, CUT)])) };
  })();
  const replayFillPanels = (fillMenu, enrich, placebo = false, fixedMenu = [MENU[0]], withCosts = false) => {
    if (!evaluation.ndxCapped) throw new Error("Need the capped index proxy to calibrate queue behavior");
    const replay = (rows, prices, from, name) =>
      stageCases(enrich(rows, name), prices, protocol, lot, from, false, fixedMenu, false, fillMenu, placebo, null, withCosts)
      .filter(({ episode }) => episode !== activeAtCutoff);
    const calibration = replay(evaluation.ndxCapped.filter(({ date }) => date < CUT), learnedMarket, "1990-01-01", "ndxCapped");
    return [calibration, Object.fromEntries(Object.entries(evaluation).map(([key, rows]) => [key, replay(rows, market, CUT, key)]))];
  };
  const fillSignal = includeFillSignal && auditStageFillSignal(...replayFillPanels(FILL_MENU, (rows) => rows));
  const fillFx = fxRates && auditStageFx(...replayFillPanels(FX_MENU, (rows) => withStageFxStates(rows, fxRates)), includeFxWalk);
  const fillHeadroom = headroomTerms && auditStageHeadroom(...replayFillPanels(HEADROOM_MENU, (rows, name) =>
    withNextCapacityFloor(rows, protocol, name === "southern" ? headroomTerms : null)));
  const guardedVxn = (rows, name) => withVxnRanks(
    withNextCapacityFloor(rows, protocol, name === "southern" ? fillVxnInput.terms : null), market, fillVxnInput.observations);
  const fillVxn = fillVxnInput && auditFillVxn(...replayFillPanels(VXN_MENU, guardedVxn));
  const pairedRanks = (includeRealizedFill || includeRankPlacebo) && (() => {
    if (!fillVxnInput) throw new Error("A realized-volatility comparison needs the VXN input");
    const annotate = realizedRankAnnotator(market);
    return replayFillPanels(includeRealizedFill ? RV_MENU : null, (rows, name) => annotate(guardedVxn(rows, name)), includeRankPlacebo);
  })();
  const modelMix = includeModelMix && (() => {
    if (!fillVxnInput || !fxRates) throw new Error("Combined rule mixing needs both VXN and exchange-rate inputs");
    const fixedMenu = makeStageSplitMenu(MENU);
    const dailyMenu = combinedFillMenu();
    const pricedMenu = includeUnitFriction ? dailyMenu.map((rule) => ({ ...rule, keepCosts: true })) : dailyMenu;
    const annotate = realizedRankAnnotator(market);
    const enrich = (rows, name) => withStageFxStates(annotate(guardedVxn(rows, name)), fxRates);
    const [train, later] = replayFillPanels(pricedMenu, enrich, false, fixedMenu, includeUnitFriction);
    const analogTraining = includeAnalogs ? Object.fromEntries(ANALOG_THRESHOLDS.map((levels) => {
      const rows = enrich(evaluation.ndxCapped.filter(({ date }) => date < CUT), "ndxCapped");
      const cases = stageCases(rows, learnedMarket, protocol, lot, "1990-01-01", false, fixedMenu, false, dailyMenu, false,
        analogReviewSignals(learnedMarket, levels)).filter(({ episode }) => episode !== activeAtCutoff);
      return [levels.join("/"), cases];
    })) : null;
    const result = auditStageModelMix(train, later, fixedMenu, dailyMenu, includeRoutedMix, includeTerminalFrontier, includeTerminalWalk,
      analogTraining, includeSearchLuck, includeUnitWeights, includeUnitFriction);
    if (!includeQuotaGrid) return result;
    const replayGrid = (raw, prices, from, name, excludeActive = true) => Object.fromEntries(GRID.map(({ id, cap, minimum }) => {
      const rows = hypotheticalHeadroom(raw.map((row) => ({ ...row, minOrderCents: minimum })), protocol, cap);
      const cases = stageCases(enrich(rows, name), prices, protocol, lot, from, false, fixedMenu, false, dailyMenu,
        false, null, false, true).filter(({ episode }) => !excludeActive || episode !== activeAtCutoff);
      return [id, cases];
    }));
    const older = replayGrid(evaluation.ndxCapped.filter(({ date }) => date < CUT), learnedMarket, "1990-01-01", "ndxCapped");
    const newer = Object.fromEntries(["ndxCapped", "cathayCapped"].map((name) =>
      [name, replayGrid(evaluation[name], market, CUT, name)]));
    const historical = attachShortWaitSignals(learnedMarket.filter(({ date }, i) => date >= "1987-01-01" && i >= 2)
      .map(({ date, adjustedClose }) => ({ date, nav: adjustedClose })), learnedMarket);
    const extended = replayGrid(historical, learnedMarket, "1987-01-01", "ndxCapped", false);
    return { ...result, quotaGrid: auditQuotaGrid(older, newer, fixedMenu, dailyMenu,
      expandedQuotaTraining(extended, "1990-01-01", CUT, activeAtCutoff), true) };
  })();
  return { scope: "bounded_stage_specific_policy_fit_not_future_optimum", cutoff: CUT, candidateCount: MENU.length, lotCents: lot,
    pricePremiumBps: PREMIUM, calibration: { episodes: eligible.length, activeEpisodeExcluded: activeAtCutoff ?? null, choices },
    holdouts, jointHindsight: {
      allCohorts: across(Object.values(cohorts), "weakestPercent"),
      excludeSingleRoundSouthern: across(beforeSouth, "weakestPercent"),
      excludeSouthernPlusAnyOneRound: across(beforeSouth, "weakestLeaveOneRoundOutPercent")
    }, ...expanded, ...(includeDelayBounds ? { delayBounds } : {}), ...(includeFillSignal ? { fillSignal } : {}),
    ...(fxRates ? { fillFx } : {}),
    ...(headroomTerms ? { fillHeadroom } : {}),
    ...(fillVxnInput ? { fillVxn } : {}),
    ...(includeRealizedFill ? { realizedFill: auditRealizedFill(...pairedRanks) } : {}),
    ...(includeRankPlacebo ? { rankPlacebo: auditRankPlacebo(...pairedRanks) } : {}),
    ...(includeModelMix ? { modelMix } : {}),
    ...(includeMix ? { mix: auditStageMix(eligible.length >= MIN_CALIBRATION_ROUNDS ? eligible : [], cohorts,
      MENU.map(({ id }) => id)) } : {}),
    ...(includeRisk ? { riskFrontier: auditStageRisk(eligible.length >= MIN_CALIBRATION_ROUNDS ? eligible : [], cohorts,
      MENU.map(({ id }) => id)) } : {}),
    ...(includeRiskMix ? { riskMix: auditStageRiskMix(eligible.length >= MIN_CALIBRATION_ROUNDS ? eligible : [], cohorts,
      MENU.map(({ id }) => id)) } : {}) };
}

function buildStageLotGrid({ market, evaluation, protocol, fxRates, fillVxnInput }) {
  if (!fxRates || !fillVxnInput) throw new Error("The lot grid uses the unchanged combined rule menu");
  const learnedMarket = market.filter(({ date }) => date < CUT);
  const activeAtCutoff = scanDrawdown(learnedMarket, "rolling252").at(-1)?.episode;
  const fixed = makeStageSplitMenu(MENU), daily = combinedFillMenu();
  const annotate = realizedRankAnnotator(market);
  const replay = (raw, prices, from) => {
    const prepared = new Map();
    return Object.fromEntries(LOT_GRID.map(({ id, lot, minimum }) => {
      if (!prepared.has(minimum)) {
        const rows = hypotheticalHeadroom(raw.map((row) => ({ ...row, minOrderCents: minimum })), protocol, LOT_GRID_CAP);
        prepared.set(minimum, withStageFxStates(annotate(withVxnRanks(
          withNextCapacityFloor(rows, protocol), market, fillVxnInput.observations)), fxRates));
      }
      const cases = stageCases(prepared.get(minimum), prices, protocol, lot, from, false, fixed, false, daily,
        false, null, false, true).filter(({ episode }) => episode !== activeAtCutoff);
      return [id, cases];
    }));
  };
  const early = replay(evaluation.ndxCapped.filter(({ date }) => date < CUT), learnedMarket, "1990-01-01");
  const holdouts = Object.fromEntries(["ndxCapped", "cathayCapped"].map((key) => [key, replay(evaluation[key], market, CUT)]));
  return auditLotGrid(early, holdouts, fixed, daily);
}

module.exports = { buildStageFit, buildStageLotGrid, fitStageRounds, stageCases, stageLags, MENU };
