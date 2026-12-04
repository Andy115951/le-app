const { firstReviewSignals } = require("./top-up-trend-study");
const { stageDelayCasePanel, assertFundReviewEpisodes } = require("./qdii-review-delay-profiles");
const { delayProfileInput } = require("./top-up-release-delay-profile");
const { reviewFxMarker } = require("./qqq-review-fx");
const { expectationPanels } = require("./top-up-expected-delay-profile");
const { cnyProfilePanels, evaluatePanels, fitRoundProfiles, prepareRoundOptions } = require("./top-up-round-miss-profiles");
const { isDate } = require("./drawdown-vxn-study");
const { GATES, createReviewRegime, supportedRegimeStages, gateReviewProfiles } = require("./top-up-review-regime-profiles");
const { auditDepthSpeedProfiles } = require("./top-up-depth-speed-profiles");
const { auditLockedSpeedExecution } = require("./top-up-depth-speed-execution");
const { auditLockedSpeedSouthern } = require("./top-up-depth-speed-southern");
const { auditSpeedRoutePlacebo } = require("./top-up-depth-speed-placebo");
const { auditSpeedQuotaShock } = require("./top-up-depth-speed-quota-shock");

const FROM = "1987-01-01", THROUGH = "1998-12-31", LOT = 4000;

function buildPreQqqProfiles(market, rates, protocol) {
  const raw = market.filter(({ date }) => date <= THROUGH);
  if (raw.at(-1)?.date !== THROUGH || raw[0]?.date >= FROM ||
      raw.some(({ date, adjustedClose }, i) => !Number.isFinite(adjustedClose) || adjustedClose <= 0 || i && raw[i - 1].date >= date)) {
    throw new Error("Need complete ordered pre-QQQ Nasdaq history through the fixed training endpoint");
  }
  const prices = raw.filter(({ date }) => date >= FROM).map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  const signals = firstReviewSignals(raw, "history").filter(({ episode, date }) => episode >= FROM && date >= FROM);
  const panel = stageDelayCasePanel(prices, raw, protocol, FROM, signals);
  const { cases } = panel;
  if (cases.length < 2 || cases.some(({ mark, firstTrigger, status }, i) =>
    status !== "matched" || mark > THROUGH || i && cases[i - 1].mark >= firstTrigger)) {
    throw new Error("Pre-QQQ profiles require distinct, nonoverlapping reviews settled before the freeze");
  }
  const fx = reviewFxMarker(rates.filter(({ date }) => date <= THROUGH));
  const usd = delayProfileInput({ preQqq: panel }, LOT, protocol).preQqq;
  const cny = delayProfileInput({ preQqq: panel }, LOT, protocol, fx.valueMark).preQqq;
  return { from: FROM, through: THROUGH, fxCoverage: fx.coverage(), profiles: { usd, cny },
    trainingRoster: usd.map(({ episode, entries, stages, mark }) => ({ episode, entries, stages, mark })) };
}

function assertDisjointProfileYears(training, groups, validatedThrough = training.at(-1)?.mark) {
  if (!isDate(validatedThrough) || !training.length || training.some(({ mark }) => !isDate(mark) || mark > validatedThrough) ||
      Object.values(groups).some((rows) => !rows?.length || rows.some(({ episode, entries }) =>
        episode <= validatedThrough || entries.some((date) => date <= validatedThrough)))) {
    throw new Error("A scored episode must be strictly later than the frozen training history");
  }
}

function transferPricePanels(older, qqq, southern, funds) {
  const source = expectationPanels(qqq, southern);
  if (!qqq.cnyValuation || funds.through !== qqq.through) throw new Error("Use the aligned QQQ FX and RMB fund archives");
  assertFundReviewEpisodes(funds.profiles, source.lateClose);
  const fx = cnyProfilePanels(qqq, source);
  const qqqOlder = { qqqOpenUsd: source.earlyOpen, qqqCloseUsd: source.earlyClose,
    qqqOpenCny: fx.earlyOpen, qqqCloseCny: fx.earlyClose };
  const qqqLater = { qqqOpenUsd: source.lateOpen, qqqCloseUsd: source.lateClose,
    qqqOpenCny: fx.lateOpen, qqqCloseCny: fx.lateClose };
  const nav = { ...funds.profiles, southernAnnounced: source.southernAnnounced };
  for (const rows of [qqqOlder, qqqLater, nav]) assertDisjointProfileYears(older.trainingRoster, rows, older.through);
  assertDisjointProfileYears(source.earlyClose, qqqLater);
  assertDisjointProfileYears(source.earlyClose, nav);
  return { source, qqqOlder, qqqLater, nav };
}

function auditPreQqqTransfer(older, qqq, southern, funds) {
  const { source, qqqOlder, qqqLater, nav } = transferPricePanels(older, qqq, southern, funds);
  const prepared = (profiles, cap, restore) => Object.fromEntries(Object.entries(profiles)
    .map(([name, rows]) => [name, prepareRoundOptions(name, rows, cap, "tenBps", restore && name !== "southernAnnounced")]));
  const settings = [0, 0.1].flatMap((cap) => [false, true].map((restoreInTraining) => {
    const { usd, cny } = prepared(older.profiles, cap, restoreInTraining);
    const train = { usdOnly: fitRoundProfiles([usd]), usdAndCny: fitRoundProfiles([usd, cny]) };
    const measure = (panels, weights, restore) => evaluatePanels(prepared(panels, cap, restore), weights);
    return { cap, restoreInTraining, fits: Object.fromEntries(Object.entries(train).map(([name, fit]) => {
      const test = (panels) => ({ regular: measure(panels, fit.weights, false), restored: measure(panels, fit.weights, true) });
      return [name, { fit, earlierQqq: test(qqqOlder), laterQqq: test(qqqLater), rmbFunds: test(nav) }];
    })) };
  }));
  return { scope: "retrospective_pre_etf_index_fit_then_locked_time_holdout_not_prospective_evidence", through: qqq.through,
    training: { from: older.from, through: older.through, fxCoverage: older.fxCoverage, rounds: older.trainingRoster },
    testRoundCount: { earlierQqq: source.earlyClose.length, laterQqq: source.lateClose.length, southern: source.southernAnnounced.length },
    settings };
}

function fitAcrossPriceEras(groups) {
  const keys = Object.keys(groups);
  if (keys.length !== 2 || Object.values(groups).some((panels) => !panels.length)) {
    throw new Error("Both distinct calibration eras need priced review panels");
  }
  return Object.fromEntries([
    ...keys.map((key) => [key, fitRoundProfiles(groups[key])]),
    ["bothEras", fitRoundProfiles(Object.values(groups).flat())]
  ]);
}

function auditJointHistoricalEras(older, qqq, southern, funds, { marketForGate, marketForSpeed, queueProtocol,
  southernExecution, calendarGuard = false, speedPlacebo = false, quotaShock = false } = {}) {
  const { source, qqqOlder, qqqLater, nav } = transferPricePanels(older, qqq, southern, funds);
  const training = { preEtf: { ndxUsd: older.profiles.usd, ndxCny: older.profiles.cny }, earlierQqq: qqqOlder };
  const holdout = { qqq: qqqLater, funds: nav };
  if (marketForGate) return auditGatedEras(training, holdout, marketForGate, qqq.through);
  if (marketForSpeed) {
    const speed = auditDepthSpeedProfiles(training, holdout, marketForSpeed, qqq.through);
    if (quotaShock) return auditSpeedQuotaShock({ speed, panels: funds.panels, market: marketForSpeed,
      protocol: queueProtocol, frontier: quotaShock === "frontier", reliability: quotaShock === "reliability",
      settlement: quotaShock === "settlement", friction: quotaShock === "friction", navBand: quotaShock === "nav-band" });
    if (speedPlacebo) {
      return auditSpeedRoutePlacebo({ speed, panels: funds.panels, market: marketForSpeed, protocol: queueProtocol });
    }
    if (calendarGuard) {
      const execution = (guard) => ({
        funds: auditLockedSpeedExecution({ speed, panels: funds.panels, market: marketForSpeed,
          protocol: southernExecution.protocol, calendarGuard: guard, includeMediumClosure: true }),
        southern: auditLockedSpeedSouthern({ speed, market: marketForSpeed, ...southernExecution, calendarGuard: guard })
      });
      return { scope: "retrospective_post_counterexample_diagnostic_calendar_merge_veto_no_refit",
        through: speed.through, frozenOriginal: execution(false), afterMergeVeto: execution(true) };
    }
    if (southernExecution) return auditLockedSpeedSouthern({ speed, market: marketForSpeed, ...southernExecution });
    return queueProtocol ? auditLockedSpeedExecution({ speed, panels: funds.panels, market: marketForSpeed, protocol: queueProtocol }) : speed;
  }
  const prepare = (prefix, panels, basis, cap, restore) => Object.fromEntries(Object.entries(panels).map(([id, rows]) =>
    [id, prepareRoundOptions(`${prefix}/${id}`, rows, cap, basis, restore && id !== "southernAnnounced")]));
  const trials = ["zeroCost", "tenBps"].flatMap((basis) => [0, 0.1].flatMap((cap) => [false, true].map((restoreInTraining) => {
    const groups = Object.fromEntries(Object.entries(training).map(([name, rows]) =>
      [name, prepare(name, rows, basis, cap, restoreInTraining)]));
    const fits = fitAcrossPriceEras(Object.fromEntries(Object.entries(groups).map(([name, panels]) => [name, Object.values(panels)])));
    const evaluate = (fit, restore) => Object.fromEntries(Object.entries(holdout).map(([name, rows]) =>
      [name, evaluatePanels(prepare(name, rows, basis, cap, restore), fit.weights)]));
    return { basis, cap, restoreInTraining, fits: Object.fromEntries(Object.entries(fits).map(([name, fit]) => [name, {
      fit,
      trainingByEra: Object.fromEntries(Object.entries(groups).map(([era, panels]) => [era, evaluatePanels(panels, fit.weights)])),
      later: evaluate(fit, false), laterRestored: evaluate(fit, true)
    }])) };
  })));
  return { scope: "historical_separate_regimes_joint_fit_no_pooled_share_units_exploratory",
    through: qqq.through, training: { preEtf: older.trainingRoster.length, earlierQqq: source.earlyClose.length },
    test: { laterQqq: source.lateClose.length, southern: source.southernAnnounced.length }, trials };
}

function auditGatedEras(training, holdout, market, through) {
  const states = createReviewRegime(market);
  const calibration = { preEtf: training.preEtf.ndxUsd, earlierQqq: training.earlierQqq.qqqCloseUsd };
  const cap = 0.1, basis = "tenBps";
  const evaluate = (panels, prefix, gate, allowed, restore) => Object.fromEntries(Object.entries(panels)
    .map(([id, rows]) => [id, prepareRoundOptions(`${prefix}/${id}`, gateReviewProfiles(rows, states, gate, allowed), cap, basis,
      restore && id !== "southernAnnounced")]));
  return { scope: "retrospective_point_in_time_price_regime_training_across_eras_not_vxn_or_prospective",
    through, cap, premiumBps: 10, minimumEpisodesPerStagePerEra: 2, gates: Object.fromEntries(Object.keys(GATES).map((gate) => {
      const support = supportedRegimeStages(calibration, states, gate);
      const trials = [false, true].map((restoreInTraining) => {
        const train = Object.entries(training).flatMap(([era, rows]) => Object.values(evaluate(rows, era, gate, support.allowed, restoreInTraining)));
        const fit = fitRoundProfiles(train);
        const test = (restore) => Object.fromEntries(Object.entries(holdout).map(([name, rows]) =>
          [name, evaluatePanels(evaluate(rows, name, gate, support.allowed, restore), fit.weights)]));
        return { restoreInTraining, fit, later: test(false), laterRestored: test(true) };
      });
      return [gate, { support, trials }];
    })) };
}

module.exports = { buildPreQqqProfiles, assertDisjointProfileYears, auditPreQqqTransfer, fitAcrossPriceEras, auditJointHistoricalEras };
