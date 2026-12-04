const { continuousReplayRows, configureCapacity } = require("./qdii-southern-terms-replay");
const { fundingDates } = require("./top-up-short-wait");
const { timingEnvelope } = require("./nq-southern-sample-plan");
const { replaySingleRelease } = require("./qdii-southern-entry-attribution");
const { oneDayCeiling } = require("./top-up-normalized-one-day-ceiling");
const { auditWaitSpanBound } = require("./nq-wait-span-bound");
const { replayActionControls } = require("./nq-price-only-action-control");
const { calendarGapFeatures, replayCalendarGapControls } = require("./nq-calendar-gap-control");
const { buildOpeningSignalMap, replayOnshoreOpeningControl } = require("./nq-onshore-opening-control");
const { cfetsParityFeatures, replayCfetsParityControls } = require("./nq-cfets-parity-control");
const { fitNikkeiMorningControl, replayNikkeiMorningControl } = require("./nq-nikkei-morning-control");
const { attachNasdaqMarketBreadth, auditNasdaqBreadthAlternatives, replayNasdaqBreadthControl } = require("./nq-market-breadth-control");
const { auditSouthernOrderPriority } = require("./qdii-southern-order-priority");
const { auditSouthernFifoCeilings } = require("./nq-southern-fifo-ceiling");
const { auditFifoVisitBudgets } = require("./nq-southern-fifo-visits");
const { auditSouthernSparseQueue } = require("./nq-southern-sparse-queue");
const { auditSouthernFillForecast, auditSouthernVolatilityContrast } = require("./nq-southern-fill-forecast");

const PAYDAYS = [1, 14, 28];
const FIRST_COMPLETE_MONTH = "2024-05-01";
const LATEST_PERIOD_START = "2026-01-01";

function boundHistory(rows, protocol, { includeFrontier = false, includeWaitSpans = false, priceModels = null, calendarModels = null,
  openingSignals = null, parityModels = null, nikkeiStudy = null, marketBreadth = false } = {}) {
  const schedules = Object.fromEntries(PAYDAYS.map((day) => [day, fundingDates(rows, day).flatMap((funding) => {
    const end = funding.index + protocol.waitSessions;
    return funding.scheduledDate >= FIRST_COMPLETE_MONTH && rows[end] ? [{ ...funding, end, mark: rows[end].date }] : [];
  })]));
  const unique = new Map(Object.values(schedules).flat().map((lot) => [lot.index, lot]));
  const priceLot = (lot) => {
    const days = rows.slice(lot.index, lot.end + 1).map((day) => ({ ...day, netCapacityCents: day.headroom }));
    const early = replaySingleRelease(days, 0, protocol), wait = replaySingleRelease(days, 1, protocol);
    const fixedEdgePercent = [early, wait].every(({ investedCents }) => investedCents === protocol.budgetCents) ?
      (wait.valueCents / early.valueCents - 1) * 100 : null;
    return { fixedEdgePercent, priorCloseDropEdgePercent: lot.bucket === "drop" ? fixedEdgePercent : 0 };
  };
  const prices = new Map([...unique].map(([index, lot]) => [index, priceLot(lot)]));
  const boundBlock = (key, filter) => {
    const samples = Object.fromEntries(Object.entries(schedules).map(([day, lots]) => [day, lots.filter(filter)]));
    const sharedDates = new Map(Object.values(samples).flat().map((lot) => [lot.index, lot]));
    const isolated = (lots) => timingEnvelope(lots.map(({ index }) => prices.get(index)));
    const calendarQueue = (lots) => {
      if (!lots.length) return null;
      const funding = new Set(lots.map(({ index }) => index));
      const plan = rows.slice(lots[0].index, lots.at(-1).end + 1).map((row, i) => ({ ...row, i, deposit: funding.has(row.index) }));
      const result = oneDayCeiling(plan, lots.map(({ bucket }) => bucket === "drop"), protocol, { includeFrontier, includeExecution: true });
      if (result.status !== "priced") return result;
      const { allDatesBest, allDatesWorst, alwaysWait, observedSignal } = result.policies;
      const impacts = result.execution;
      return { ...result, policies: { allDatesBest, allDatesWorst, alwaysWait, priorCloseDrop: observedSignal },
        execution: { allDatesBest: impacts.allDatesBest, allDatesWorst: impacts.allDatesWorst,
          alwaysWait: impacts.alwaysWait, priorCloseDrop: impacts.observedSignal },
        ...(includeWaitSpans ? { waitSpanBound: auditWaitSpanBound(plan, lots.map(({ bucket }) => bucket === "drop"), protocol) } : {}),
        ...(priceModels ? { priceOnlyControls: replayActionControls(plan, protocol, priceModels) } : {}),
        ...(calendarModels ? { calendarGapControls: replayCalendarGapControls(plan, protocol, calendarModels) } : {}),
        ...(openingSignals ? { onshoreOpeningControl: replayOnshoreOpeningControl(plan, protocol, openingSignals) } : {}),
        ...(parityModels ? { cfetsParityControls: replayCfetsParityControls(plan, protocol, parityModels) } : {}),
        ...(nikkeiStudy ? { nikkeiMorningControls: replayNikkeiMorningControl(plan, protocol, nikkeiStudy) } : {}),
        ...(marketBreadth ? { nasdaqMarketBreadth: replayNasdaqBreadthControl(plan, protocol) } : {}),
        clearsHalfPercentInHindsight: allDatesBest.edgeVsEarliestPercent >= protocol.minRelativeEdgePercent };
    };
    return [key, { allUniqueDates: isolated([...sharedDates.values()]), byFundingSchedule:
      Object.fromEntries(Object.entries(samples).map(([day, lots]) => [day, { isolatedLots: isolated(lots), sharedQueue: calendarQueue(lots) }])) }];
  };
  return Object.fromEntries([
    boundBlock("all", () => true),
    boundBlock("earlier", ({ mark }) => mark < LATEST_PERIOD_START),
    boundBlock("2026", ({ scheduledDate }) => scheduledDate >= LATEST_PERIOD_START)
  ]);
}

function auditExecutionSizes(rows, protocol) {
  const summarize = (panel) => Object.fromEntries(Object.entries(panel.byFundingSchedule).map(([day, { sharedQueue }]) => {
    if (sharedQueue?.status !== "priced") return [day, sharedQueue];
    const { lots, principalCents, execution, policies } = sharedQueue;
    return [day, { lots, principalCents, alwaysWait: execution.alwaysWait, priorCloseDrop: execution.priorCloseDrop,
      allDatesBestEdgePercent: policies.allDatesBest.edgeVsEarliestPercent }];
  }));
  const sizes = [...new Set([protocol.budgetCents, 2 * 20000, 4 * 20000])];
  const capacityModes = Object.fromEntries(["announced", "constant200"].map((mode) =>
    [mode, configureCapacity(rows, protocol, mode)]));
  return sizes.map((budgetCents) => ({ budgetCents, byCapacity: Object.fromEntries(Object.entries(capacityModes).map(([mode, days]) => {
    const study = boundHistory(days, { ...protocol, budgetCents });
    return [mode, { all: summarize(study.all), recent: summarize(study["2026"]) }];
  })) }));
}

function buildNqSouthernHistoryBound({ periods, market, nav, protocol, includeFrontier = false, includeWaitSpans = false,
  includeExecutionSizes = false, includeOrderPriority = false, includeFifoCeilings = false, includeFillForecast = false, includeFifoVisitBudgets = false,
  includeSparseQueue = false, sparseQueueAllPaydays = false,
  fillForecastNav = null, maxFillHorizon = 1, fillForecastVxn = null, fillVolatilityInteractions = false, includeTail = false,
  priceModels = null, calendarModels = null, onshoreBars = null, parityModels = null, nikkeiBars = null, breadthStatistics = null }) {
  if (protocol?.shareCode !== "021000" || protocol.waitSessions !== 22 || protocol.reservePercent !== 50 ||
      protocol.minRelativeEdgePercent !== 0.5 || periods?.length !== 3) throw new Error("Use the fixed Southern I study and its reviewed terms periods");
  const { rows, bridgedClosures } = continuousReplayRows(periods, protocol, market, nav);
  const marketCalendar = calendarModels || onshoreBars || parityModels || nikkeiBars || breadthStatistics || includeFillForecast ? new Set([...periods.flatMap(({ nasdaqCalendar }) => nasdaqCalendar.closedDates),
    ...bridgedClosures.map(({ date }) => date)]) : null;
  let studyRows = calendarModels ? calendarGapFeatures(rows, calendarModels.closes.filter(({ date }) => !marketCalendar.has(date))) :
    parityModels ? cfetsParityFeatures(rows, parityModels.closes.filter(({ date }) => !marketCalendar.has(date)), parityModels.parity) : rows;
  const openingSignals = onshoreBars ? buildOpeningSignalMap({ bars: onshoreBars, market: market.filter(({ date }) => !marketCalendar.has(date)),
    through: periods.at(-1).through }) : null;
  const nikkeiStudy = nikkeiBars ? fitNikkeiMorningControl(nikkeiBars, market.filter(({ date }) => !marketCalendar.has(date)), periods.at(-1).through) : null;
  const through = periods.at(-1).through;
  const fillInputs = includeFillForecast ? { rows, protocol, from: FIRST_COMPLETE_MONTH, recentFrom: LATEST_PERIOD_START,
    market: market.filter(({ date }) => !marketCalendar.has(date) && date !== "2019-04-19"), cathayNav: fillForecastNav, includeTail } : null;
  const statistics = breadthStatistics?.filter(({ date }) => date <= through);
  if (statistics) studyRows = attachNasdaqMarketBreadth(studyRows, market.filter(({ date }) => !marketCalendar.has(date)), statistics);
  const bases = Object.fromEntries(["announced", "constant200"].map((mode) => {
    const days = configureCapacity(studyRows, protocol, mode);
    const base = boundHistory(days, protocol, { includeFrontier, includeWaitSpans, priceModels, calendarModels, openingSignals,
      parityModels, nikkeiStudy, marketBreadth: Boolean(statistics) });
    return [mode, statistics ? { ...base, breadthAlternatives2026: auditNasdaqBreadthAlternatives(days, protocol, LATEST_PERIOD_START, through) } : base];
  }));
  return { scope: "historical_nav_only_no_intraday_evidence_no_nq_score", from: FIRST_COMPLETE_MONTH,
    through: periods.at(-1).through, markAfterOpenDays: protocol.waitSessions, modeledOpenDays: rows.length,
    bridgedClosures: bridgedClosures.map(({ date }) => date), requiredRelativeEdgePercent: protocol.minRelativeEdgePercent,
    ...(includeExecutionSizes ? { executionSizes: auditExecutionSizes(rows, protocol) } : {}),
    ...(includeOrderPriority ? { orderPriority: auditSouthernOrderPriority(rows, protocol) } : {}),
    ...(includeFifoCeilings ? { fifoCeilings: auditSouthernFifoCeilings(rows, protocol,
      { from: FIRST_COMPLETE_MONTH, recentFrom: LATEST_PERIOD_START }) } : {}),
    ...(includeFifoVisitBudgets ? { fifoVisitBudgets: auditFifoVisitBudgets(rows, protocol,
      { from: FIRST_COMPLETE_MONTH, recentFrom: LATEST_PERIOD_START }) } : {}),
    ...(includeSparseQueue ? { sparseQueue: auditSouthernSparseQueue(rows, protocol,
      { from: FIRST_COMPLETE_MONTH, recentFrom: LATEST_PERIOD_START, allPaydays: sparseQueueAllPaydays }) } : {}),
    ...(fillForecastVxn ? { fillVolatility: auditSouthernVolatilityContrast(fillInputs, fillForecastVxn,
      { interactions: fillVolatilityInteractions }) } :
      fillInputs ? { fillForecast: maxFillHorizon > 1 ? Object.fromEntries([1, 2, 5].filter((lag) => lag <= maxFillHorizon).map((holdSessions) =>
      [holdSessions, auditSouthernFillForecast({ ...fillInputs, includeTail: includeTail && holdSessions !== 2,
        holdSessions, matchLabelSessions: maxFillHorizon, includeHorizonChoice: holdSessions === 5 })])) :
      auditSouthernFillForecast(fillInputs) } : {}),
    ...(nikkeiStudy ? { nikkeiMorningCalibration: nikkeiStudy.calibration } : {}),
    ...(statistics ? { nasdaqMarketBreadthArchive: { rows: statistics.length, through: statistics.at(-1)?.date ?? null,
      rowsWithoutCounts: statistics.filter(({ counts }) => !counts).length,
      scope: "nasdaq_listed_issues_not_nasdaq100_constituents" } } : {}), bases };
}

module.exports = { buildNqSouthernHistoryBound, boundHistory, auditExecutionSizes };
