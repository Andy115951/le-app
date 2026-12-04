const { stageCases, MENU } = require("./top-up-review-stage-fit");
const { prepareSouthernDealing } = require("./qdii-southern-minimum-study");
const { attachShortWaitSignals } = require("./top-up-short-wait");
const { hypotheticalHeadroom } = require("./top-up-capacity-training-labels");
const { withNextCapacityFloor } = require("./top-up-review-stage-headroom");
const { commonHeadroomTransfer, HEADROOM_TRANSFER_MENU } = require("./top-up-review-stage-headroom-transfer");
const { withStageFxStates, FX_MENU } = require("./top-up-review-stage-fx");
const { RATES, auditStageCashYield } = require("./top-up-review-stage-cash-yield");
const { auditLotRisk } = require("./top-up-review-stage-lot-risk");
const { auditLotOracle, LOCKED_ORACLE_RULES } = require("./top-up-review-stage-lot-oracle");
const { prepareReleaseCloses } = require("./top-up-review-stage-adaptive-release");
const { prepareLearnedRelease } = require("./top-up-review-stage-learned-release");
const { prepareOracleBasis } = require("./top-up-review-stage-oracle-basis");
const { scanLocalReviews } = require("./top-up-local-reset-review");
const { selectLocalOnlyRounds } = require("./top-up-review-local-transfer");
const { auditNextInteractionEpisodes } = require("./top-up-review-stage-next-episodes");
const { NEXT_MODEL_RULES, prepareNextModel, PAIRED_NEXT_MODEL_RULES, preparePairedNextModel,
  VOLATILITY_NEXT_MODEL_RULES, INTERACTION_NEXT_MODEL_RULES, prepareVolatilityNextModel, volatilityNextContrasts,
  auditNextForecastLabels } =
  require("./top-up-review-stage-next-model");
const { CHALLENGER, auditCutoffReliability, auditLockedMissChallenger, auditCutoffEnvelope } =
  require("./top-up-review-stage-cutoff-reliability");
const { CAP, LOT_GRID, LOCKED, FRACTIONS, fillFractions, withFractionHeadroom, fractionExecution, freezeTransferFractions,
  compareLockedLotTransfer } = require("./top-up-review-stage-lot-transfer");

const FROM = "2015-01-01", EPS = 1e-8;
const LINKED = "dropLinked:5:0";
const mean = (xs) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const identity = ({ episode, reviewIdentity }) => episode + ":" + reviewIdentity;
const sign = (x) => Math.abs(x) <= EPS ? 0 : Math.sign(x);

function screenPreBoundaryOracle(cases, activeEpisode, boundary) {
  return cases.map((row) => {
    if (row.status === "matched" && (!row.mark || row.mark >= boundary)) return { ...row, status: "unsettled_at_boundary" };
    // An active round is complete for this comparison only once its last review has settled.
    if (row.episode === activeEpisode && row.stages.at(-1) !== 20) return { ...row, status: "unfinished_review_at_boundary" };
    return row;
  });
}

function samePriceCalendar(a, b) {
  return a.status === b.status && a.mark === b.mark && a.entries.join() === b.entries.join();
}

function compareStageTransfer({ indexCommon, fundCommon, indexOwn, fundOwn }, policy) {
  const sets = [indexCommon, fundCommon, indexOwn, fundOwn];
  const maps = sets.map((rows) => new Map(rows.map((row) => [identity(row), row])));
  for (const [index, fund] of [[maps[0], maps[1]], [maps[2], maps[3]]]) {
    if (index.size !== fund.size || [...index].some(([key, row]) => !fund.has(key) || !samePriceCalendar(row, fund.get(key)))) {
      throw new Error("Repricing must keep the original review, funding dates, and settlement");
    }
  }
  const all = [...new Set(maps.flatMap((map) => [...map.keys()]))];
  const pairs = all.flatMap((key) => {
    const [a, b, c, d] = maps.map((map) => map.get(key));
    if ([a, b, c, d].some((row) => row?.status !== "matched")) return [];
    const compare = (field) => {
      const [iCommon, fCommon, iOwn, fOwn] = [a, b, c, d].map((row) => row.choices[policy][field]);
      return { iCommon, fCommon, iOwn, fOwn, navEffectCommon: fCommon - iCommon,
        navEffectOwn: fOwn - iOwn, calendarEffectIndex: iOwn - iCommon,
        calendarEffectFund: fOwn - fCommon, interaction: (fOwn - fCommon) - (iOwn - iCommon) };
    };
    return [{ episode: a.episode, reviews: a.reviewIdentity, commonEntries: a.entries, ownEntries: c.entries,
      timely: compare("timely"), weakest: compare("weakest") }];
  });
  const summarize = (metric) => {
    const details = pairs.map((row) => row[metric]);
    if (!details.length) return null;
    const averages = Object.fromEntries(Object.keys(details[0]).map((key) => [key, mean(details.map((row) => row[key]))]));
    if (Math.abs(averages.fOwn - averages.iCommon - averages.calendarEffectIndex - averages.navEffectOwn) > EPS ||
        Math.abs(averages.fOwn - averages.iCommon - averages.navEffectCommon - averages.calendarEffectFund) > EPS) {
      throw new Error("Calendar and valuation decomposition does not reconcile");
    }
    const without = (i) => mean(details.flatMap(({ fOwn }, j) => i === j ? [] : [fOwn]));
    return { ...averages, navSignChangesOnOwnCalendar: details.filter(({ iOwn, fOwn }) => sign(iOwn) !== sign(fOwn)).length,
      calendarSignChangesWithIndexPricing: details.filter(({ iCommon, iOwn }) => sign(iCommon) !== sign(iOwn)).length,
      winningOwnRounds: details.filter(({ fOwn }) => fOwn > EPS).length,
      weakestOwnAfterOmittingOne: details.length > 1 ? Math.min(...details.map((_, i) => without(i))) : null };
  };
  return { matchedEpisodes: pairs.length, excludedReviewSets: all.length - pairs.length, timely: summarize("timely"),
    weakest: summarize("weakest"), pairs };
}

function auditStageFundTransfer({ market, funds, through, protocol, lot, selected, activeEpisodeExcluded, includeHeadroomTransfer }) {
  const rules = [...new Set([selected, LINKED])];
  if (rules.some((key) => !MENU.some(({ id }) => id === key))) throw new Error("Transfer needs pre-established stage definitions");
  const indices = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const own = Object.fromEntries(Object.entries(funds).map(([name, nav]) => [name,
    prepareSouthernDealing({ market, nav, from: FROM, through, protocol }).rows]));
  const dates = Object.values(own).map((rows) => new Set(rows.map(({ date }) => date)));
  const common = new Set([...dates[0]].filter((date) => dates.every((calendar) => calendar.has(date))));
  if (!common.has(through)) throw new Error("All comparison funds need the same final coverage date");
  const plan = (rows, useIndex) => attachShortWaitSignals(hypotheticalHeadroom(rows.map((row) => ({ ...row,
    minOrderCents: 100, nav: useIndex ? indices.get(row.date) : row.nav })), protocol), market);
  const replay = (rows, useIndex) => stageCases(plan(rows, useIndex), market, protocol, lot, FROM, false)
    .filter(({ episode }) => episode !== activeEpisodeExcluded);
  const reference = Object.values(own)[0].filter(({ date }) => common.has(date));
  const indexCommon = replay(reference, true);
  const headroomTransfer = includeHeadroomTransfer && (() => {
    const gated = (rows, useIndex) => stageCases(withNextCapacityFloor(plan(rows, useIndex), protocol), market, protocol,
      lot, FROM, false, [MENU[0]], false, HEADROOM_TRANSFER_MENU).filter(({ episode }) => episode !== activeEpisodeExcluded);
    return commonHeadroomTransfer(gated(reference, true), Object.fromEntries(Object.entries(own).map(([name, rows]) =>
      [name, gated(rows.filter(({ date }) => common.has(date)), false)])));
  })();
  return { scope: "paired_rmb_nav_and_dealing_calendar_proxy_not_independent_market", from: FROM, through, lotCents: lot,
    commonDays: common.size, results: Object.fromEntries(Object.entries(own).map(([name, rows]) => {
      const indexOwn = replay(rows, true), fundOwn = replay(rows, false);
      const fundCommon = replay(rows.filter(({ date }) => common.has(date)), false);
      return [name, { ownDays: rows.length, policies: Object.fromEntries(rules.map((key) => [key,
        compareStageTransfer({ indexCommon, fundCommon, indexOwn, fundOwn }, key)])) }];
    })), ...(includeHeadroomTransfer ? { headroomTransfer } : {}) };
}

function auditStageLotTransfer({ market, funds, through, protocol, fxRates, activeEpisodeExcluded, includeFractions = false,
  includeFractionHeadroom = false, includeCashYield = false, includePathRisk = false, includeCutoffReliability = false,
  includeCutoffChallenger = false, includeCutoffEnvelope = false, includeLotOracle = false, includeNextModel = false,
  includePairedNextModel = false, volatilityObservations = null, includeNextInteractions = false, oracleGross = null,
  includeFractionScreen = false, includeDelayHorizon = false }) {
  const oracleBasis = oracleGross && prepareOracleBasis(oracleGross, fxRates);
  const releaseCloses = includeDelayHorizon ? prepareReleaseCloses(market) : null;
  const learnedRelease = includeDelayHorizon ? prepareLearnedRelease(market, attachShortWaitSignals(
    prepareSouthernDealing({ market, nav: funds.cathay, from: "2011-01-01", through, protocol }).rows, market), 10, true) : null;
  const [earliest, ...locked] = ["earliest", ...LOCKED].map((id) => {
    const rule = FX_MENU.find((row) => row.id === id);
    if (!rule) throw new Error("Missing a locked share-transfer rule");
    return { ...rule, keepTrace: true };
  });
  const unguarded = includeFractions ? fillFractions(locked) : locked;
  const gated = includeFractionHeadroom ? withFractionHeadroom(unguarded) : [];
  const daily = [earliest, ...unguarded, ...gated];
  const candidates = daily.slice(1).map(({ id }) => id);
  const nextModel = includeNextModel && prepareNextModel(market);
  const navTraining = (includePairedNextModel || volatilityObservations) && attachShortWaitSignals(
    prepareSouthernDealing({ market, nav: funds.cathay, from: "2011-01-01", through, protocol }).rows, market);
  const pairedNext = includePairedNextModel && preparePairedNextModel(market, navTraining);
  const volatilityNext = volatilityObservations && prepareVolatilityNextModel(market, navTraining, volatilityObservations);
  const interactionNext = includeNextInteractions && prepareVolatilityNextModel(market, navTraining, volatilityObservations, 10, true);
  const fixed = [{ ...MENU[0], id: "fixed:0:0:0:0" }];
  const prices = market.filter(({ date }) => date >= FROM && date <= through)
    .map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  const own = { index: prices, ...Object.fromEntries(Object.entries(funds).map(([name, nav]) => [name,
    prepareSouthernDealing({ market, nav, from: FROM, through, protocol }).rows])) };
  const calendars = Object.values(own).map((rows) => new Set(rows.map(({ date }) => date)));
  const common = new Set(prices.map(({ date }) => date).filter((date) => calendars.every((dates) => dates.has(date))));
  if (!common.has(through)) throw new Error("All comparison funds must cover the common transfer endpoint");
  const panels = { common: Object.fromEntries(Object.entries(own).map(([name, rows]) =>
    [name, rows.filter(({ date }) => common.has(date))])), native: own };
  const nextForecastDiagnostic = interactionNext && auditNextForecastLabels(Object.fromEntries(
    Object.entries(panels.common).filter(([name]) => name !== "index").map(([name, rows]) =>
      [name, attachShortWaitSignals(rows, market)])), interactionNext.annotate);
  const makePlan = (calendar, minimum) => {
    const rows = withStageFxStates(attachShortWaitSignals(hypotheticalHeadroom(calendar
      .map((row) => ({ ...row, minOrderCents: minimum })), protocol, CAP), market), fxRates);
    return includeFractionHeadroom ? withNextCapacityFloor(rows, protocol) : rows;
  };
  const prepared = Object.fromEntries([100, 2000].map((minimum) => [minimum, Object.fromEntries(
    Object.entries(panels).map(([mode, rows]) => [mode, Object.fromEntries(Object.entries(rows)
      .map(([name, calendar]) => [name, makePlan(calendar, minimum)]))]))]));
  const replay = (rows, prices, lot, from) => stageCases(rows, prices, protocol, lot, from, false, fixed, false, daily)
    .filter(({ episode }) => episode !== activeEpisodeExcluded);
  const historical = includeFractions || includePathRisk || includeCutoffReliability ? (() => {
    const oldMarket = market.filter(({ date }) => date < FROM);
    const oldRows = oldMarket.filter(({ date }) => date >= "1990-01-01")
      .map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
    const oldPlans = Object.fromEntries([100, 2000].map((minimum) => [minimum, makePlan(oldRows, minimum)]));
    return Object.fromEntries(LOT_GRID.map(({ id, lot, minimum }) => [id, {
      rows: oldPlans[minimum], cases: replay(oldPlans[minimum], oldMarket, lot, "1990-01-01")
    }]));
  })() : null;
  const wider = includeCutoffChallenger && (() => {
    const oldMarket = market.filter(({ date }) => date < FROM);
    const oldRows = oldMarket.filter(({ date }, i) => date >= "1987-01-01" && i >= 2)
      .map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
    const only = daily.filter(({ id }) => id === "earliest" || id === CHALLENGER);
    if (only.length !== 2) throw new Error("The locked cutoff challenger requires its original 90% definition");
    return Object.fromEntries([100, 2000].map((minimum) => {
      const cases = stageCases(makePlan(oldRows, minimum), oldMarket, protocol, CAP * 2, "1987-01-01", false, fixed, false,
        only, false, null, false, true).filter((row) => row.episode !== activeEpisodeExcluded ||
          (row.status === "matched" && row.stages.at(-1) === 20 && row.mark < FROM));
      return [minimum, cases];
    }));
  })();
  const oracleHistory = includeLotOracle && (() => {
    const marketBeforeTest = market.filter(({ date }) => date < FROM);
    const rows = marketBeforeTest.filter(({ date }) => date >= "1987-01-01")
      .map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
    const rules = daily.filter(({ id }) => id === earliest.id || LOCKED_ORACLE_RULES.includes(id));
    if (rules.length !== 1 + LOCKED_ORACLE_RULES.length) throw new Error("Historical oracle needs the original locked rules");
    return { market: marketBeforeTest, rules,
      localOlder: scanLocalReviews(marketBeforeTest), localRecent: scanLocalReviews(market).filter(({ episode }) => episode >= FROM),
      plans: Object.fromEntries([100, 2000].map((minimum) => [minimum, makePlan(rows, minimum)])) };
  })();
  const cases = Object.fromEntries(LOT_GRID.map(({ id, lot, minimum }) => {
    const mode = (key) => Object.fromEntries(Object.entries(prepared[minimum][key]).map(([name, rows]) =>
      [name, replay(rows, market, lot, FROM)]));
    const shared = mode("common"), own = mode("native");
    const outputsBySide = { common: shared, native: own };
    const carry = includeCashYield && Object.fromEntries(Object.entries({ common: shared, native: own }).map(([name, panels]) =>
      [name, auditStageCashYield(Object.fromEntries(Object.entries(panels).map(([key, cases]) =>
        [key, { rows: prepared[minimum][name][key], cases }])), candidates, lot, protocol)]));
    const pathRisk = includePathRisk && auditLotRisk(historical[id],
      Object.fromEntries(Object.entries(outputsBySide).flatMap(([side, panels]) =>
        Object.entries(panels).map(([name, cases]) => [`${side}/${name}`, { rows: prepared[minimum][side][name], cases }]))),
      candidates, lot, protocol, 10);
    const cutoffPanels = includeCutoffReliability && Object.fromEntries(Object.entries(outputsBySide).flatMap(([side, panels]) =>
      Object.entries(panels).map(([name, cases]) => [`${side}/${name}`, cases])));
    const cutoffReliability = includeCutoffReliability && auditCutoffReliability(historical[id].cases, cutoffPanels, candidates);
    const cutoffEnvelope = includeCutoffEnvelope && auditCutoffEnvelope(historical[id].cases, cutoffPanels, candidates);
    const lotOracle = oracleHistory && (() => {
      const rows = oracleHistory.plans[minimum];
      const earlierFrom = "1987-01-01";
      const oldCases = screenPreBoundaryOracle(stageCases(rows, oracleHistory.market, protocol, lot, earlierFrom, false,
        fixed, false, oracleHistory.rules), activeEpisodeExcluded, FROM);
      const base = { "pre2015/index": { rows, cases: oldCases },
        ...Object.fromEntries(Object.entries(outputsBySide).flatMap(([side, panels]) =>
          Object.entries(panels).map(([name, cases]) => [`${side}/${name}`, { rows: prepared[minimum][side][name], cases }]))) };
      const local = Object.entries(base).map(([id, { rows, cases }]) => {
        const older = id === "pre2015/index";
        const localCases = stageCases(rows, older ? oracleHistory.market : market, protocol, lot, older ? earlierFrom : FROM,
          false, fixed, false, oracleHistory.rules, false, older ? oracleHistory.localOlder : oracleHistory.localRecent);
        const dateIndices = new Map(rows.map(({ date }, index) => [date, index]));
        const originalWindows = cases.map((row) => row.mark ? row : { ...row,
          mark: rows[dateIndices.get(row.entries.at(-1)) + protocol.waitSessions]?.date });
        const { matched, excluded } = selectLocalOnlyRounds(originalWindows, localCases, rows.at(-1).date);
        return [`localOnly/${id}`, { rows, cases: matched, excluded }];
      });
      const scores = auditLotOracle({ ...base, ...Object.fromEntries(local) }, lot, protocol, 10, oracleBasis, includeFractionScreen,
        includeDelayHorizon, releaseCloses, learnedRelease);
      for (const [id, { excluded }] of local) scores[id].excluded.push(...excluded);
      return scores;
    })();
    const causal = (model, policies, includeContrast = false, includeEpisodes = false) => {
      const ids = policies.map(({ id }) => id);
      const run = (side) => Object.fromEntries(Object.entries(prepared[minimum][side]).map(([name, raw]) => {
        const ready = model.annotate(includeFractionHeadroom ? raw : withNextCapacityFloor(raw, protocol));
        return [name, stageCases(ready, market, protocol, lot, FROM, false, fixed, false, [earliest, ...policies])
          .filter(({ episode }) => episode !== activeEpisodeExcluded)];
      }));
      const commonNext = run("common"), nativeNext = run("native");
      return { ...compareLockedLotTransfer(commonNext, nativeNext, ids),
        execution: { common: fractionExecution(commonNext, ids), native: fractionExecution(nativeNext, ids) },
        ...(includeContrast ? { versusMatchedPrice: { common: volatilityNextContrasts(commonNext, ids),
          native: volatilityNextContrasts(nativeNext, ids) } } : {}),
        ...(includeEpisodes ? { episodeStability: auditNextInteractionEpisodes({ common: commonNext, native: nativeNext }) } : {}) };
    };
    const cutoffChallenger = wider && lot === CAP * 2 && auditLockedMissChallenger({
      originalOlderIndex: historical[id].cases,
      widerOlderIndex: wider[minimum],
      ...Object.fromEntries(Object.entries(outputsBySide).flatMap(([side, panels]) =>
        Object.entries(panels).map(([name, cases]) => [`${side}/${name}`, cases])))
    });
    return [id, { ...compareLockedLotTransfer(shared, own, candidates),
      ...(includeFractionHeadroom ? { execution: { common: fractionExecution(shared, candidates),
        native: fractionExecution(own, candidates) } } : {}), ...(includeCashYield ? { cashYield: carry } : {}),
      ...(includePathRisk ? { pathRisk } : {}), ...(includeCutoffReliability ? { cutoffReliability } : {}),
      ...(cutoffChallenger ? { cutoffChallenger } : {}), ...(includeCutoffEnvelope ? { cutoffEnvelope } : {}),
      ...(lotOracle ? { lotOracle } : {}), ...(nextModel ? { nextModel: causal(nextModel, NEXT_MODEL_RULES) } : {}),
      ...(pairedNext ? { pairedNextModel: causal(pairedNext, PAIRED_NEXT_MODEL_RULES) } : {}),
      ...(volatilityNext ? { volatilityNext: causal(volatilityNext, VOLATILITY_NEXT_MODEL_RULES, true) } : {}),
      ...(interactionNext ? { interactionNext: causal(interactionNext, INTERACTION_NEXT_MODEL_RULES, true, lot === CAP * 4) } : {}) }];
  }));
  const fractions = includeFractions && (() => {
    const training = Object.fromEntries(Object.entries(historical).map(([id, { cases }]) => [id, cases]));
    return { testedPercentages: FRACTIONS, fitted: freezeTransferFractions(training, cases, unguarded.map(({ id }) => id)),
      ...(includeFractionHeadroom ? { knownHeadroom: Object.fromEntries(["strict", "clip"].map((gate) => [
        gate, freezeTransferFractions(training, cases, gated.filter(({ headroomGate }) => headroomGate === gate).map(({ id }) => id))
      ])) } : {}) };
  })();
  return { scope: "locked_lot_rules_transfer_common_dated_orders_not_independent_markets", from: FROM, through,
    capCents: CAP, commonDays: common.size, grid: LOT_GRID, cases, ...(includeFractions ? { fractions } : {}),
    ...(includeCashYield ? { cashYieldRates: RATES } : {}), ...(nextModel ? { nextModel: nextModel.diagnostics() } : {}),
    ...(pairedNext ? { pairedNextModel: pairedNext.diagnostics() } : {}),
    ...(volatilityNext ? { volatilityNext: volatilityNext.diagnostics() } : {}),
    ...(interactionNext ? { interactionNext: interactionNext.diagnostics(), nextForecastDiagnostic } : {}) };
}

module.exports = { auditStageFundTransfer, compareStageTransfer, auditStageLotTransfer, screenPreBoundaryOracle };
