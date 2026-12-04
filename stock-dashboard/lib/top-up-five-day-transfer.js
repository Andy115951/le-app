const { isDate } = require("./drawdown-vxn-study");
const { prepareQdiiNavBasis } = require("./qdii-nav-basis");
const { extractSouthernNav } = require("./qdii-southern-nav-check");
const { prepareSouthernDealing, reserveModeledDca } = require("./qdii-southern-minimum-study");
const { attachShortWaitSignals, fundingDates } = require("./top-up-short-wait");
const { fundedPlan } = require("./top-up-normalized-drop");
const { learnFiveDayRegime, scoreFiveDayRegime, trailingDirection } = require("./top-up-five-day-regime");
const { PUBLICATION_LAGS, fxDirection, learnFxAdjustment, scoreFxAdjustment } = require("./top-up-five-day-fx");
const { attachNormalizedDrop } = require("./top-up-normalized-signal");
const { vxnRankMap } = require("./top-up-vxn-five-day");
const { scoreShortFamily, selectShortFamily } = require("./top-up-five-day-family");
const { learnConditionalLag, scoreConditionalLag, scoreEarlierConditionalLag } = require("./top-up-five-day-conditioning");
const { STATES, SESSION_LAGS, leadershipDirection } = require("./top-up-five-day-leadership");
const tracking = require("./top-up-five-day-tracking");

const TRAIN_FROM = "2015-01-01", TRAIN_THROUGH = "2019-12-31";
const HOLDOUT_FROM = "2025-01-01";
const BACKCAST_FROM = "2011-01-01", BACKCAST_THROUGH = "2014-12-31";
const REVIEWED_EXCLUSION = "2019-04-19";
const PAYDAYS = [1, 7, 14, 21, 28];
const CAP = 20000, MIN_ORDER = 100;

function pairedHoldoutCalendar(market, valuations, from, through) {
  const maps = Object.values(valuations).map((rows) => new Map(rows.map(({ date, nav }) => [date, nav])));
  const sessions = market.filter(({ date }) => date <= through && maps.every((map) => map.has(date)));
  const anchor = sessions.findLastIndex(({ date }) => date <= from);
  if (anchor < 0 || sessions.at(-1)?.date !== through) throw new Error("Both funds and the index must share the start anchor and exact terminal date");
  const common = sessions.slice(anchor);
  return { common, nav: Object.fromEntries(Object.keys(valuations).map((key, i) =>
    [key, common.map(({ date }) => ({ date, nav: maps[i].get(date) }))])) };
}

function buildFiveDayTransfer({ through, market, cathay, southern, protocol, rates = null, vxn = null, ndxe = null, gross = null,
  backcastTracking = false }) {
  if (!isDate(through) || through <= HOLDOUT_FROM || protocol?.reservePercent !== 50 || protocol.waitSessions !== 22) {
    throw new Error("Use the five-day policy's complete training and minimum holdout calendar");
  }
  if (vxn && !rates) throw new Error("The full short-window comparison requires both currency and VXN inputs");
  if (gross && !rates) throw new Error("Tracking residuals require both the USD gross index and CNY-per-USD rates");
  if (backcastTracking && (!gross?.length || !rates?.length || gross[0].date > "2010-11-30" || rates[0].date > "2010-11-30")) {
    throw new Error("Tracking backcast requires gross index and FX history reaching November 2010 for warmup");
  }
  market = market.filter(({ date }) => date !== REVIEWED_EXCLUSION);
  const direction = trailingDirection(market);
  const { series: cathayNav } = prepareQdiiNavBasis(cathay);
  const rawSouthern = extractSouthernNav(southern);
  if (rawSouthern.some(({ date, unitNav, cumulativeNav }) => date <= through && Math.abs(unitNav - cumulativeNav) > 1e-5)) {
    throw new Error("Southern NAV shows distributions; reconcile those before transferring this model");
  }
  const southernNav = rawSouthern.map(({ date, unitNav }) => ({ date, nav: unitNav }));
  const paired = pairedHoldoutCalendar(market, { cathay: cathayNav, southern: southernNav }, HOLDOUT_FROM, through);
  const daily = (nav, from, through) => reserveModeledDca(attachShortWaitSignals(
    prepareSouthernDealing({ market, nav, from, through, protocol }).rows, market), protocol.ordinaryCents, CAP, MIN_ORDER);
  const training = daily(cathayNav, TRAIN_FROM, TRAIN_THROUGH);
  const middle = rates || ndxe ? daily(cathayNav, "2020-01-01", "2024-12-31") : null;
  const backcast = backcastTracking ? daily(cathayNav, BACKCAST_FROM, BACKCAST_THROUGH) : null;
  const fxStates = rates ? PUBLICATION_LAGS.map((days) => [days, fxDirection(rates, days)]) : [];
  const leadership = ndxe ? SESSION_LAGS.map((lag) => [lag, leadershipDirection(market, ndxe, lag)]) : [];
  const residuals = gross ? tracking.BUFFER_DAYS.map((bufferDays) => {
    const feature = (nav) => tracking.trackingDirection({ nav, market, gross, rates, bufferDays });
    return [bufferDays, { cathay: feature(cathayNav), southern: feature(southernNav) }];
  }) : [];
  const tests = Object.fromEntries(Object.entries(paired.nav).map(([key, nav]) => [key, daily(nav, HOLDOUT_FROM, through)]));
  let family;
  if (vxn) {
    const early = daily(cathayNav, "2020-01-01", "2022-12-30");
    const late = daily(cathayNav, "2023-01-01", "2024-12-31");
    const dates = [...middle, ...tests.cathay];
    family = { early, late, normalized: new Map(attachNormalizedDrop(dates, market).map(({ date, normalizedDrop }) => [date, normalizedDrop])),
      vxn: vxnRankMap(dates, market, vxn, "2020-01-01", through), fx: fxStates[0][1] };
  }
  const plan = (rows, day) => fundedPlan(rows, fundingDates(rows, day).flatMap((lot) =>
    rows[lot.index + protocol.waitSessions] ? [{ ...lot, end: lot.index + protocol.waitSessions }] : []));
  const paydays = Object.fromEntries(PAYDAYS.map((day) => {
    const trainPlan = plan(training, day);
    const model = learnFiveDayRegime(trainPlan, direction, protocol);
    const inputs = Object.fromEntries(Object.entries(tests).map(([key, rows]) => [key, plan(rows, day)]));
    const executionDays = (rows) => rows.map(({ date, deposit, priorCloseDate, headroom }) => [date, deposit, priorCloseDate, headroom]);
    if (JSON.stringify(executionDays(inputs.cathay)) !== JSON.stringify(executionDays(inputs.southern))) {
      throw new Error("Funds must use the same cash flows, dated signals and dealing capacity");
    }
    const scored = Object.fromEntries(Object.entries(inputs).map(([key, rows]) =>
      [key, scoreFiveDayRegime(model, rows, direction, protocol, { auditOmissions: true })]));
    const middlePlan = middle ? plan(middle, day) : null;
    const earlierPlan = backcast ? plan(backcast, day) : null;
    const earlierModel = earlierPlan ? learnFiveDayRegime(earlierPlan, direction, protocol) : null;
    if (rates) {
      scored.fx = Object.fromEntries(fxStates.map(([delay, fx]) => {
        const fit = learnFxAdjustment(trainPlan, model, direction, fx, protocol);
        const score = (rows) => scoreFxAdjustment(fit, rows, direction, fx, protocol);
        return [delay, { fit, middleCathay: score(middlePlan), cathay: score(inputs.cathay), southern: score(inputs.southern) }];
      }));
    }
    if (ndxe) scored.leadership = Object.fromEntries(leadership.map(([lag, indicator]) => {
      const fit = learnConditionalLag(trainPlan, model, direction, indicator, STATES, protocol);
      const score = (rows) => scoreConditionalLag(fit, rows, direction, indicator, protocol);
      return [lag, { fit, middleCathay: score(middlePlan), cathay: score(inputs.cathay), southern: score(inputs.southern) }];
    }));
    if (gross) scored.tracking = Object.fromEntries(residuals.map(([days, features]) => {
      const fit = learnConditionalLag(trainPlan, model, direction, features.cathay, tracking.STATES, protocol);
      const score = (rows, key) => scoreConditionalLag(fit, rows, direction, features[key], protocol);
      const earlierCathay = earlierPlan ? scoreEarlierConditionalLag({ model: fit, training: trainPlan, plan: earlierPlan,
        direction, indicator: features.cathay, protocol }) : null;
      const olderFit = earlierPlan ? learnConditionalLag(earlierPlan, earlierModel, direction, features.cathay, tracking.STATES, protocol) : null;
      const olderFitForward = olderFit ? { fit: olderFit, nextCathay: scoreConditionalLag(olderFit, trainPlan, direction, features.cathay, protocol) } : null;
      return [days, { fit, ...(earlierCathay ? { earlierCathay, olderFitForward } : {}), middleCathay: score(middlePlan, "cathay"),
        cathay: score(inputs.cathay, "cathay"), southern: score(inputs.southern, "southern") }];
    }));
    if (family) {
      const score = (rows) => scoreShortFamily({ ...family, plan: rows, direction, fxFit: scored.fx[14].fit, protocol });
      const full = score(plan(middle, day)), early = score(plan(family.early, day)), late = score(plan(family.late, day));
      const selection = selectShortFamily(full, early, late);
      const evaluation = Object.fromEntries(Object.entries(inputs).map(([key, rows]) => [key, score(rows)]));
      const selectedEvaluation = selection.status !== "selected" ? null : Object.fromEntries(
        ["bestPositive", "positiveInBoth"].map((key) => [key, Object.fromEntries(Object.entries(evaluation).map(([fund, result]) =>
          [fund, result.policies?.[selection[key]] ?? null]))]));
      scored.family = { selection, ranking: { full, early, late }, evaluation, selectedEvaluation };
    }
    return [day, scored];
  }));
  return { scope: "historical_same_market_transfer_not_independent_forward_validation", trainingFund: "cathay_160213",
    trainingFrom: TRAIN_FROM, trainingThrough: TRAIN_THROUGH, excludedSourceDate: REVIEWED_EXCLUSION,
    ...(backcast ? { backcastFrom: BACKCAST_FROM, backcastThrough: BACKCAST_THROUGH } : {}),
    holdoutFrom: HOLDOUT_FROM, through, commonDatesIncludingAnchor: paired.common.length, paydays };
}

module.exports = { buildFiveDayTransfer, pairedHoldoutCalendar };
