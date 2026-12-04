const { auditSparseTransfer } = require("./top-up-day28-sparse-transfer");
const { priorDrawdowns, firstPullbackLag, WAIT, SETTLEMENT } = require("./top-up-pullback-ladder");
const { actionablePaydaySchedule } = require("./top-up-actionable-payday");
const { configureCapacity } = require("./qdii-southern-terms-replay");
const { priceSparseFriction } = require("./top-up-day28-sparse-consensus");
const { summarizeCutoffReliability } = require("./top-up-cutoff-reliability-envelope");
const { priceReleaseSlips, summarizeReleaseSlips } = require("./top-up-release-slip-audit");
const { scoreWaitExchanges, summarizeWaitExchanges } = require("./top-up-month-end-wait-exchange");
const { startVariableReceiptAudit } = require("./top-up-variable-receipt-audit");
const { priceTouchPaths, summarizeTouchPaths } = require("./top-up-month-end-touch-cost");
const { earliestReceiptHeadroom, startQueueGateAudit } = require("./top-up-month-end-queue-gate");
const { startSlackAudit } = require("./top-up-month-end-slack");
const { startSameVisitCeiling } = require("./top-up-same-visit-ceiling");
const { startAnnualVisitAudit } = require("./top-up-once-yearly-wait");

const LOTS = [4000, 80000], EPS = 1e-8;
const FRACTIONS = [0, 10, 25, 50, 75, 100];
const SLACK_SENSITIVITY_LOTS = [30000, 150000];

function chooseLockedShallow(depths, choices) {
  return ({ index }, { nominal }) => {
    const key = choices[nominal.slice(0, 4)];
    if (key === "earliest") return 0;
    if (key === "shallow1") return firstPullbackLag(depths, index, 1);
    throw new Error("No supported locked rule for the nominal funding year");
  };
}

function monthEndSetup({ rows, protocol, from }) {
  if (!rows.length) throw new Error("Need observed fund rows before the settlement cutoff");
  const receipts = actionablePaydaySchedule(rows, rows[0].date, rows.at(-1).date,
    { payday: "28", matchAllPaydays: true, accessOffset: 1 }).filter(({ nominal }) => nominal >= from);
  if (!receipts.length) throw new Error("Need at least one complete common month-end lot");
  const markIndex = receipts.at(-1).index + 1 + WAIT + SETTLEMENT;
  if (!rows[markIndex]) throw new Error("The settlement mark must precede the sample cutoff");
  const capacity = configureCapacity(rows.slice(0, markIndex + 1), protocol, "announced");
  return { receipts, capacity, mark: rows[markIndex].date, months: receipts.map(({ nominal }) => nominal.slice(0, 7)) };
}

function cutoffPlan({ rows, receipts, capacity, offsets, choose }) {
  const starts = new Set(receipts.map(({ index }, i) => index + offsets[i]));
  if (starts.size !== receipts.length) throw new Error("The mixed cutoff must preserve distinct funded lots");
  const lags = receipts.map(({ index, nominal }, i) => choose(rows[index + offsets[i]], { nominal, offset: offsets[i] }));
  if (lags.some((lag) => !Number.isInteger(lag) || lag < 0 || lag > WAIT)) throw new Error("Need valid fixed-rule release lags");
  // Prior dates protect ordinary DCA headroom, but an isolated extra queue starts at the first funded lot.
  const first = receipts[0].index + offsets[0];
  const plan = capacity.slice(first).map((row, i) => ({ ...row, i, deposit: starts.has(first + i) }));
  return { plan, lags };
}

function emptyCutoffReport() {
  return Object.fromEntries(LOTS.map((lot) => [lot, { matched: 0, negative: 0, matchedAfterCancelOne: 0, negativeAfterCancelOne: 0,
    comparedAfterCancelOne: 0, differentNegativeAfterCancelOne: 0, worst: null, worstAfterCancelOne: null }]));
}

function auditProjectedMonthEndCutoffs({ rows, protocol, from, choose, reservePercents = null, includeReliability = false,
  includeReleaseSlip = false, includeWaitExchange = false, includeVariableReceipts = false, includeTouchCost = false,
  includeQueueGate = false, includeSameVisitCeiling = false, includeOneExtraVisit = false, annualVisitSignals = null }) {
  const { receipts, capacity, mark, months } = monthEndSetup({ rows, protocol, from });
  if (receipts.length > 12) throw new Error("Mixed receipt access is limited to a single mature projection year");
  const fractions = reservePercents ? [...new Set([protocol.reservePercent, ...reservePercents])] : [protocol.reservePercent];
  if (fractions.some((pct) => !FRACTIONS.includes(pct))) throw new Error("Use the prespecified waiting fractions");
  const patterns = 2 ** receipts.length;
  const byFraction = Object.fromEntries(fractions.map((pct) => [pct, emptyCutoffReport()]));
  const reliabilityPaths = Object.fromEntries(LOTS.map((lot) => [lot, []]));
  const releasePaths = Object.fromEntries(LOTS.map((lot) => [lot, []]));
  const exchangePaths = Object.fromEntries(LOTS.map((lot) => [lot, []]));
  const touchPaths = Object.fromEntries(LOTS.map((lot) => [lot, []]));
  const queueGate = includeQueueGate ? new Map(LOTS.map((lot) => [lot, startQueueGateAudit(months.length)])) : null;
  const slackSensitivity = includeQueueGate ? SLACK_SENSITIVITY_LOTS.map((lot) => [lot, startSlackAudit(months.length)]) : [];
  const sameVisit = includeSameVisitCeiling ? [...LOTS, ...SLACK_SENSITIVITY_LOTS].map((lot) =>
    [lot, startSameVisitCeiling(months.length, { includeOneExtraVisit })]) : [];
  const annualVisit = annualVisitSignals ? [...LOTS, ...SLACK_SENSITIVITY_LOTS].map((lot) =>
    [lot, startAnnualVisitAudit(months, lot, protocol, annualVisitSignals)]) : [];
  const variableReceipts = includeVariableReceipts ? new Map(LOTS.map((lot) =>
    [lot, startVariableReceiptAudit(months, lot, protocol, { includeLateRelease: includeReleaseSlip })])) : null;
  for (let mask = 0; mask < patterns; mask++) {
    const offsets = receipts.map((_, i) => (mask >> i) & 1);
    const { plan, lags } = cutoffPlan({ rows, receipts, capacity, offsets, choose });
    if (includeReleaseSlip) for (const lot of LOTS) {
      releasePaths[lot].push({ mask, ...priceReleaseSlips(plan, lot, protocol, lags) });
    }
    if (includeWaitExchange) for (const lot of LOTS) {
      exchangePaths[lot].push({ mask, ...scoreWaitExchanges(plan, lot, protocol, lags) });
    }
    if (queueGate) for (const [lot, audit] of queueGate) audit.add(mask, plan, lot, protocol, lags);
    for (const [lot, audit] of slackSensitivity) audit.add(mask, plan, lot, protocol, lags, earliestReceiptHeadroom(plan, lot));
    for (const [lot, audit] of sameVisit) audit.add(mask, plan, lot, protocol);
    for (const [, audit] of annualVisit) audit.add(mask, plan);
    const witness = (edgePercent) => ({ edgePercent, missed: months.filter((_, i) => offsets[i]) });
    const cancelSign = {};
    for (const reservePercent of fractions) for (const lot of LOTS) {
      const detailed = includeReliability && reservePercent === protocol.reservePercent;
      const priced = priceSparseFriction(plan, lot, { ...protocol, reservePercent }, reservePercent ? lags : lags.map(() => 0), true, detailed);
      const expectedLate = includeReleaseSlip ? releasePaths[lot].at(-1).byMaxExtraDays[1].worst?.edgePercent ?? null : undefined;
      if (variableReceipts && reservePercent === protocol.reservePercent) {
        const audit = variableReceipts.get(lot);
        audit.checkUniform(plan, lags, priced?.netAt10BpsPercent ?? null, expectedLate);
        audit.add(mask, plan, lags);
      }
      if (includeTouchCost && reservePercent === protocol.reservePercent) {
        const touch = priceTouchPaths(plan, lot, protocol, lags, includeReleaseSlip);
        const zero = touch.planned?.netPercent ?? null;
        const lateZero = touch.slips?.every(Boolean) ? Math.min(...touch.slips.map(({ netPercent }) => netPercent)) : null;
        const matches = (a, b) => a === b || (a !== null && b !== null && Math.abs(a - b) < EPS);
        if (!matches(zero, priced?.netAt10BpsPercent ?? null) || (includeReleaseSlip && !matches(lateZero, expectedLate))) {
          throw new Error("Zero additional touch cost must reproduce the original replay");
        }
        touchPaths[lot].push({ mask, ...touch });
      }
      if (detailed) {
        const detail = priced?.cancellationDetail;
        reliabilityPaths[lot].push(detail ? { mask, baseline: detail.baselineTerminalCents, before: priced.netAt10BpsPercent,
          randomCancel: detail.randomCancelEdgePercent, worstCancel: detail.worstCancelEdgePercent } : { mask });
      }
      if (!priced) continue;
      const acc = byFraction[reservePercent][lot], value = priced.netAt10BpsPercent, cancelled = priced.netAt10BpsWithoutBestWaitPercent;
      acc.matched++;
      if (value < -EPS) acc.negative++;
      if (!acc.worst || value < acc.worst.edgePercent) acc.worst = witness(value);
      if (Number.isFinite(cancelled)) {
        cancelSign[reservePercent + ":" + lot] = cancelled < -EPS;
        acc.matchedAfterCancelOne++;
        if (cancelled < -EPS) acc.negativeAfterCancelOne++;
        if (!acc.worstAfterCancelOne || cancelled < acc.worstAfterCancelOne.edgePercent) acc.worstAfterCancelOne = witness(cancelled);
      }
    }
    for (const reservePercent of fractions) for (const lot of LOTS) {
      const baseline = cancelSign[protocol.reservePercent + ":" + lot], actual = cancelSign[reservePercent + ":" + lot];
      if (baseline === undefined || actual === undefined) continue;
      const acc = byFraction[reservePercent][lot];
      acc.comparedAfterCancelOne++;
      if (baseline !== actual) acc.differentNegativeAfterCancelOne++;
    }
  }
  return { scope: "full_queue_enumeration_not_cutoff_probabilities", mark,
    months, patterns, byLot: byFraction[protocol.reservePercent], ...(reservePercents ? { byFraction } : {}),
    ...(includeReliability ? { reliability: Object.fromEntries(LOTS.map((lot) => [lot,
      summarizeCutoffReliability(reliabilityPaths[lot], months.length)])) } : {}),
    ...(includeReleaseSlip ? { releaseSlip: Object.fromEntries(LOTS.map((lot) => [lot,
      summarizeReleaseSlips(releasePaths[lot], months)])) } : {}),
    ...(includeWaitExchange ? { waitExchange: Object.fromEntries(LOTS.map((lot) => [lot,
      summarizeWaitExchanges(exchangePaths[lot], months.length)])) } : {}),
    ...(variableReceipts ? { variableReceipts: Object.fromEntries([...variableReceipts].map(([lot, audit]) =>
      [lot, audit.report()])) } : {}),
    ...(includeTouchCost ? { touchCost: Object.fromEntries(LOTS.map((lot) =>
      [lot, summarizeTouchPaths(touchPaths[lot], months.length)])) } : {}),
    ...(queueGate ? { queueGate: Object.fromEntries([...queueGate].map(([lot, audit]) => [lot, audit.report()])),
      sameVisitSlackSizeSensitivity: Object.fromEntries(slackSensitivity.map(([lot, audit]) => [lot, audit.report()])) } : {}),
    ...(includeSameVisitCeiling ? { sameVisitCeiling: Object.fromEntries(sameVisit.map(([lot, audit]) =>
      [lot, audit.report()])) } : {}),
    ...(annualVisitSignals ? { annualVisitTest: Object.fromEntries(annualVisit.map(([lot, audit]) => [lot, audit.report()])) } : {}) };
}

function auditSettledYearReliability({ rows, protocol, choices, depths, projection, mixed,
  includeReleaseSlip = false, includeWaitExchange = false, includeVariableReceipts = false, includeTouchCost = false,
  includeQueueGate = false, includeSameVisitCeiling = false, includeOneExtraVisit = false, annualVisitSignals = null }) {
  const first = Number(rows[0].date.slice(0, 4)), last = projection.year;
  const results = [];
  for (let year = first; year <= last; year++) {
    if (year === last) {
      results.push([year, mixed]);
      continue;
    }
    const end = (year + 1) + "-01-01", from = year + "-01-01";
    const prior = rows.filter(({ date }) => date < end);
    const available = actionablePaydaySchedule(prior, prior[0].date, prior.at(-1).date,
      { payday: "28", matchAllPaydays: true, accessOffset: 1 }).some(({ nominal }) => nominal >= from);
    if (!available) continue;
    const report = auditProjectedMonthEndCutoffs({ rows: prior, protocol, from,
      choose: chooseLockedShallow(depths, choices), includeReliability: true,
      includeReleaseSlip, includeWaitExchange, includeVariableReceipts, includeTouchCost, includeQueueGate, includeSameVisitCeiling,
      includeOneExtraVisit, annualVisitSignals });
    if (report.mark >= end) throw new Error("Historical yearly reliability must avoid overlapping outcomes");
    results.push([year, report]);
  }
  for (const [i, [, report]] of results.entries()) {
    if (i && results[i - 1][1].mark >= report.months[0] + "-01") {
      throw new Error("Yearly observation windows cannot overlap");
    }
  }
  return Object.fromEntries(results.map(([year, { mark, months, patterns, reliability, releaseSlip, waitExchange,
    variableReceipts, touchCost, queueGate, sameVisitSlackSizeSensitivity, sameVisitCeiling, annualVisitTest }]) =>
    [year, { mark, months, patterns, reliability, ...(releaseSlip ? { releaseSlip } : {}),
      ...(waitExchange ? { waitExchange } : {}), ...(variableReceipts ? { variableReceipts } : {}),
      ...(touchCost ? { touchCost } : {}), ...(queueGate ? { queueGate, sameVisitSlackSizeSensitivity } : {}),
      ...(sameVisitCeiling ? { sameVisitCeiling } : {}), ...(annualVisitTest ? { annualVisitTest } : {}) }]));
}

function selectMonthEndFraction({ rows, protocol, choose, decisionDate }) {
  const prior = rows.filter(({ date }) => date < decisionDate);
  const { receipts, capacity, mark, months } = monthEndSetup({ rows: prior, protocol, from: rows[0].date });
  if (mark >= decisionDate) throw new Error("Cannot select a fraction before its calibration outcome settles");
  const plans = [0, 1].map((offset) => cutoffPlan({ rows: prior, receipts, capacity, choose, offsets: receipts.map(() => offset) }));
  const controls = Object.fromEntries(FRACTIONS.map((reservePercent) => {
    const edges = plans.flatMap(({ plan, lags }) => LOTS.map((lot) => {
      const scenario = priceSparseFriction(plan, lot, { ...protocol, reservePercent }, reservePercent ? lags : lags.map(() => 0));
      if (!scenario) return null;
      return reservePercent && lags.some(Boolean) ? scenario.netAt10BpsWithoutBestWaitPercent : scenario.netAt10BpsPercent;
    }));
    return [reservePercent, edges.every(Number.isFinite) ? Math.min(...edges) : null];
  }));
  if (controls[0] !== 0) throw new Error("Fraction selection needs a fully invested zero-wait baseline");
  const fraction = FRACTIONS.reduce((best, candidate) => controls[candidate] !== null && controls[candidate] > controls[best] + EPS
    ? candidate : best, 0);
  return { decisionDate, mark, months, worstCaseByFractionPercent: controls, fraction };
}

function auditChronologicalSouthernTransfer({ rows, market, protocol, choices, projection,
  includeReleaseSlip = false, includeWaitExchange = false, includeVariableReceipts = false, includeTouchCost = false,
  includeQueueGate = false, includeSameVisitCeiling = false, includeOneExtraVisit = false, annualVisitSignals = null }) {
  const depths = priorDrawdowns(rows, market);
  const summarize = (report) => {
    const access = Object.fromEntries(Object.entries(report.byAccessOffset).map(([offset, lane]) => [offset, {
      matchedPaydays: lane.matchedPaydays, positiveAfterCost: lane.positiveAfterCost,
      positiveAfterCostAndCancelOne: lane.positiveAfterCostAndCancelOne, zeroWaitPaydays: lane.zeroWaitPaydays.length,
      worstNetPercentByLot: Object.fromEntries(LOTS.map((lot) => {
        const values = lane.lanes.map(({ lots }) => lots[lot]?.netAt10BpsPercent ?? null);
        return [lot, values.every(Number.isFinite) ? Math.min(...values) : null];
      }))
    }]));
    const intersection = (key) => access[0][key].filter((day) => access[1][key].includes(day));
    return { months: report.months, mark: report.mark, nativeDay28: report.nativeDay28, access,
      positiveInBothAccessModes: intersection("positiveAfterCost"),
      positiveInBothWhenCancelOne: intersection("positiveAfterCostAndCancelOne") };
  };
  const run = (locked, fundingThrough, fundingFrom) => Object.fromEntries(["announced", "uncapped"].map((capacityMode) => [
    capacityMode, summarize(auditSparseTransfer({ rows, protocol, capacityMode, fundingFrom, fundingThrough,
      choose: chooseLockedShallow(depths, locked) }))
  ]));
  const priorOnly = run(choices, "2025-12-31");
  const projectedChoices = projection && ["earliest", "shallow1"].includes(projection.rule) ?
    { ...choices, [projection.year]: projection.rule } : null;
  const through = rows.at(-1).date;
  const eligibleProjection = projectedChoices && through >= projection.decisionDate;
  const mixed = eligibleProjection ? auditProjectedMonthEndCutoffs({ rows, protocol, from: projection.decisionDate,
    choose: chooseLockedShallow(depths, projectedChoices), reservePercents: FRACTIONS, includeReliability: true,
    includeReleaseSlip, includeWaitExchange, includeVariableReceipts, includeTouchCost, includeQueueGate, includeSameVisitCeiling,
    includeOneExtraVisit, annualVisitSignals }) : null;
  const fractionChoice = mixed ? selectMonthEndFraction({ rows, protocol, choose: chooseLockedShallow(depths, choices),
    decisionDate: projection.decisionDate }) : null;
  return { scope: "frozen_chronological_choices_later_historical_announced_quota_replay",
    selection: choices, projection, priorOnly,
    withProjection: projectedChoices ? run(projectedChoices, through) : null,
    projectedYearOnly: eligibleProjection ?
      run(projectedChoices, through, projection.decisionDate) : null,
    projectedMonthEndMixedCutoff: mixed,
    ...(annualVisitSignals ? { annualVisitTraining: annualVisitSignals.metadata } : {}),
    ...(fractionChoice ? { monthEndFractionSelection: { ...fractionChoice, lockedTest: mixed.byFraction[fractionChoice.fraction] },
      reliabilityBySettledYear: auditSettledYearReliability({ rows, protocol, choices, depths, projection, mixed,
        includeReleaseSlip, includeWaitExchange, includeVariableReceipts, includeTouchCost, includeQueueGate, includeSameVisitCeiling,
        includeOneExtraVisit, annualVisitSignals }) } : {}) };
}

module.exports = { auditChronologicalSouthernTransfer, chooseLockedShallow, auditProjectedMonthEndCutoffs, selectMonthEndFraction,
  auditSettledYearReliability };
