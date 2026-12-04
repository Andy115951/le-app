const { actionablePaydaySchedule } = require("./top-up-actionable-payday");
const { startAnnualVisitAudit } = require("./top-up-once-yearly-wait");
const { buildTransferCohort, FUNDS } = require("./top-up-capacity-label-transfer");
const { attachShortWaitSignals } = require("./top-up-short-wait");
const { configureCapacity } = require("./qdii-southern-terms-replay");
const { WAIT, SETTLEMENT } = require("./top-up-pullback-ladder");
const { startAnnualReserveSizing, compareAnnualSizes } = require("./top-up-annual-reserve-sizing");
const { startSameVisitCeiling } = require("./top-up-same-visit-ceiling");
const { startAnnualTwoQuarterAudit } = require("./top-up-two-quarter-waits");

const PHASES = ["01", "14", "28"], EPS = 1e-8;

function matchedPhasePlan(calendar, schedule, { months, mark }) {
  const end = calendar.findIndex(({ date }) => date === mark);
  const dates = new Map(schedule.map((row) => [row.nominal.slice(0, 7), row.index]));
  const indices = months.map((month) => dates.get(month));
  if (!months.length || end < 0 || indices.some((index, i) => !Number.isInteger(index) || index < 0 ||
    index + 1 + WAIT + SETTLEMENT > end || (i && index <= indices[i - 1] + 1)) ||
    indices.some((index, i) => calendar[index].date < months[i] + "-01")) {
    throw new Error("Every phase needs the same distinct funding months and fully settled common mark");
  }
  return { end, indices };
}

function summarizePhases(phases) {
  const [first] = Object.values(phases);
  const ids = Object.keys(first.rules).filter((key) => key !== "blind");
  return Object.fromEntries(ids.map((key) => {
    const margins = Object.fromEntries(PHASES.map((day) => {
      const report = phases[day];
      const edge = report.rules[key].weightedWithinBudgetPercent;
      const blind = report.rules.blind.weightedWithinBudgetPercent;
      const exact = report.cutoffSensitivity.pairedRules[key];
      return [day, {
        vsEarliestPercent: edge, vsFirstEligiblePoints: Number.isFinite(edge) && Number.isFinite(blind) ? edge - blind : null,
        bothPositiveEveryPath: exact.complete ? exact.jointlyWinsEveryPath : null
      }];
    }));
    const rows = Object.values(margins);
    const min = (field) => rows.every((row) => Number.isFinite(row[field])) ? Math.min(...rows.map((row) => row[field])) : null;
    const weakestVsEarliest = min("vsEarliestPercent"), weakestVsFirstEligible = min("vsFirstEligiblePoints");
    return [key, { margins, weakestVsEarliest, weakestVsFirstEligible,
      beatsBothOnEveryPhase: Number.isFinite(weakestVsEarliest) && Number.isFinite(weakestVsFirstEligible) ?
        weakestVsEarliest > EPS && weakestVsFirstEligible > EPS : null,
      beatsBothOnEveryPhaseAndPath: rows.some(({ bothPositiveEveryPath }) => bothPositiveEveryPath === null) ? null :
        rows.every(({ bothPositiveEveryPath }) => bothPositiveEveryPath) }];
  }));
}

function summarizePhaseCeilings(phases) {
  const byPhase = PHASES.map((day) => {
    const { rules, choiceCeiling, staticChoices } = phases[day];
    return { day, blind: rules.blind.weightedWithinBudgetPercent, staticChoices,
      fixedFive: choiceCeiling.weightedFixedFiveBestPercent, flexible: choiceCeiling.weightedOneToFiveBestPercent };
  });
  const complete = byPhase.every(({ blind, fixedFive, flexible, staticChoices }) =>
    [blind, fixedFive, flexible].every(Number.isFinite) && Array.isArray(staticChoices));
  if (!complete) return { complete: false };
  const worst = (rule) => Math.min(...byPhase.map((row) => row[rule] - Math.max(0, row.blind)));
  const [first] = byPhase;
  if (byPhase.some(({ staticChoices }) => staticChoices.length !== first.staticChoices.length ||
    staticChoices.some(({ month, lag }, i) => month !== first.staticChoices[i].month || lag !== first.staticChoices[i].lag))) {
    throw new Error("The same nominal month and lag must mean the same action across phases");
  }
  const score = (month, lag, edges) => {
    const byDay = Object.fromEntries(byPhase.map(({ day, blind }, i) => [day,
      { vsEarliestPercent: edges[i], vsFirstEligiblePoints: edges[i] - blind }]));
    return { month, lag, byDay, weakestJointMarginPoints: Math.min(...byPhase.map(({ blind }, i) => edges[i] - Math.max(0, blind))) };
  };
  const abstain = score(null, 0, [0, 0, 0]);
  let bestCommonMonthAndLag = abstain, comparableStaticOptions = 0;
  for (const [i, { month, lag }] of first.staticChoices.entries()) {
    const edges = byPhase.map(({ staticChoices }) => staticChoices[i].edge);
    if (!edges.every(Number.isFinite)) continue;
    comparableStaticOptions++;
    const candidate = score(month, lag, edges);
    if (candidate.weakestJointMarginPoints > bestCommonMonthAndLag.weakestJointMarginPoints + EPS) bestCommonMonthAndLag = candidate;
  }
  const flexibleWeakestMargin = worst("flexible");
  if (bestCommonMonthAndLag.weakestJointMarginPoints > flexibleWeakestMargin + EPS) {
    throw new Error("A common calendar choice cannot exceed the independently optimized ceiling");
  }
  return { complete: true, comparableStaticOptions, theoreticalStaticOptions: first.staticChoices.length,
    perPhase: Object.fromEntries(byPhase.map(({ day, blind, fixedFive, flexible }) => [day,
      { blindVsEarliestPercent: blind, fixedFiveVsEarliestPercent: fixedFive, flexibleVsEarliestPercent: flexible,
        flexibleJointMarginPoints: flexible - Math.max(0, blind) }])),
    fixedFiveWeakestMarginPoints: worst("fixedFive"), flexibleWeakestMarginPoints: flexibleWeakestMargin,
    bestCommonMonthAndLag };
}

function summarizePhaseVisitBudget(phases) {
  const byDay = Object.fromEntries(PHASES.map((day) => {
    const report = phases[day];
    const { weightedPossibleEdgePercent, positivePaths, withOneAdditionalVisit } = report.byMaxDelay[5];
    const visit = withOneAdditionalVisit[10];
    return [day, { paths: report.paths, settledPaths: report.covered,
      noAddedDatePercent: weightedPossibleEdgePercent, oneAddedDatePercent: visit.weightedEdgePercent,
      incrementalAddedDatePoints: visit.weightedIncrementalEdgePoints,
      pathsWithNoDateGain: positivePaths, pathsUsingNewDate: visit.usedPaths }];
  }));
  const complete = Object.values(byDay).every(({ paths, settledPaths }) => paths === settledPaths);
  const extrema = (key) => {
    const xs = Object.values(byDay).map((row) => row[key]);
    return complete && xs.every(Number.isFinite) ? [Math.min(...xs), Math.max(...xs)] : null;
  };
  return { complete, byDay, rangeNoAddedDatePercent: extrema("noAddedDatePercent"), rangeOneAddedDatePercent: extrema("oneAddedDatePercent"),
    rangeIncrementalAddedDatePoints: extrema("incrementalAddedDatePoints") };
}

function replayPhases({ calendar, capacity, protocol, reference, lots, signals }) {
  const from = Object.values(reference).flatMap(({ months }) => months).sort()[0] + "-01";
  const through = calendar.at(-1).date;
  const schedules = Object.fromEntries(PHASES.map((payday) => [payday,
    actionablePaydaySchedule(calendar, from, through, { payday, accessOffset: 1 })]));
  return Object.fromEntries(Object.entries(reference).map(([year, row]) => {
    const { months, mark } = row, paths = 2 ** months.length;
    const variants = Object.fromEntries(PHASES.map((day) => {
      const { end, indices } = matchedPhasePlan(calendar, schedules[day], row);
      const start = indices[0], days = capacity.slice(start, end + 1).map((entry, i) => ({ ...entry, i }));
      const audits = lots.map((lot) => [lot, startAnnualVisitAudit(months, lot, protocol, signals)]);
      const sizing = signals.includeAnnualReserveSizing ? lots.map((lot) => [lot, startAnnualReserveSizing(months.length, lot, protocol)]) : [];
      const budgets = signals.includeAnnualVisitBudget ? lots.map((lot) => [lot,
        startSameVisitCeiling(months.length, { includeOneExtraVisit: true, delays: [5], visitCosts: [10] })]) : [];
      const twoQuarter = signals.includeAnnualTwoQuarterWaits ? lots.map((lot) =>
        [lot, startAnnualTwoQuarterAudit(months, lot, protocol, signals)]) : [];
      for (let mask = 0; mask < paths; mask++) {
        const starts = new Set(indices.map((index, i) => index - start + ((mask >> i) & 1)));
        const plan = days.map((entry, i) => ({ ...entry, deposit: starts.has(i) }));
        for (const [, audit] of audits) audit.add(mask, plan);
        for (const [, audit] of sizing) audit.add(mask, plan);
        for (const [lot, audit] of budgets) audit.add(mask, plan, lot, protocol);
        for (const [, audit] of twoQuarter) audit.add(mask, plan);
      }
      const sized = Object.fromEntries(sizing.map(([lot, audit]) => [lot, audit.report()]));
      const visitBudget = Object.fromEntries(budgets.map(([lot, audit]) => [lot, audit.report()]));
      const quarters = Object.fromEntries(twoQuarter.map(([lot, audit]) => [lot, audit.report()]));
      return [day, Object.fromEntries(audits.map(([lot, audit]) =>
        [lot, { ...audit.report(), sizing: sized[lot], visitBudget: visitBudget[lot], twoQuarter: quarters[lot] }]))];
    }));
    const byPhaseAtLot = (lot) => Object.fromEntries(PHASES.map((day) => [day, variants[day][lot]]));
    const byLot = Object.fromEntries(lots.map((lot) => [lot, summarizePhases(byPhaseAtLot(lot))]));
    const ceilingByLot = signals.includeAnnualPhaseCeiling ? Object.fromEntries(lots.map((lot) =>
      [lot, summarizePhaseCeilings(byPhaseAtLot(lot))])) : null;
    const reserveSizingByLot = signals.includeAnnualReserveSizing ? Object.fromEntries(lots.map((lot) =>
      [lot, ceilingByLot[lot].complete ? compareAnnualSizes(Object.fromEntries(PHASES.map((day) => [day, {
        half: ceilingByLot[lot].perPhase[day], sizes: variants[day][lot].sizing
      }]))) : null])) : null;
    const visitBudgetByLot = signals.includeAnnualVisitBudget ? Object.fromEntries(lots.map((lot) =>
      [lot, summarizePhaseVisitBudget(Object.fromEntries(PHASES.map((day) => [day, variants[day][lot].visitBudget])))])) : null;
    const twoQuarterByLot = signals.includeAnnualTwoQuarterWaits ? Object.fromEntries(lots.map((lot) => [lot,
      Object.fromEntries(PHASES.map((day) => [day, variants[day][lot].twoQuarter]))])) : null;
    return [year, { months, mark, pathsPerPhase: paths, byLot, ...(ceilingByLot ? { ceilingByLot } : {}),
      ...(reserveSizingByLot ? { reserveSizingByLot } : {}), ...(visitBudgetByLot ? { visitBudgetByLot } : {}),
      ...(twoQuarterByLot ? { twoQuarterByLot } : {}) }];
  }));
}

function auditAnnualPaydayTransfer({ rows, protocol, market, cathay, guangfa, dacheng, signals, southernReference, holdout }) {
  const scoped = { ...signals, compareTailReleases: false, includeAnnualChoiceCeiling: !!signals.includeAnnualPhaseCeiling,
    includeAnnualCutoffSensitivity: true };
  const southern = replayPhases({ calendar: rows, capacity: configureCapacity(rows, protocol, "announced"),
    reference: southernReference, lots: [4000, 30000, 80000, 150000], protocol, signals: scoped });
  const proxy = Object.fromEntries(Object.entries(holdout.byGrossCapCents).map(([cap, reference]) => {
    const { calendar, capacity } = buildTransferCohort({ cathay, guangfa, dacheng, protocol, grossCapCents: Number(cap),
      from: holdout.from, through: holdout.through, payday: "28", matchAllPaydays: true });
    const features = new Map(attachShortWaitSignals(calendar, market).map((row) => [row.date, row]));
    const picks = new Map();
    const proxySignals = { ...scoped, pick: ({ date }, month) => {
      const key = date + ":" + month;
      if (!picks.has(key)) picks.set(key, signals.pick(features.get(date), month));
      return picks.get(key);
    } };
    return [cap, Object.fromEntries(FUNDS.map((fund, i) => [fund, replayPhases({ calendar, capacity: capacity[i],
      reference, lots: [4000, 80000], protocol, signals: proxySignals })]))];
  }));
  const assertReference = (actual, referenceRules) => {
    const close = (a, b) => a === b || Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= EPS;
    for (const [key, rule] of Object.entries(actual)) {
      const expected = referenceRules[key].weightedWithinBudgetPercent;
      const expectedBlind = referenceRules.blind.weightedWithinBudgetPercent;
      const paired = Number.isFinite(expected) && Number.isFinite(expectedBlind) ? expected - expectedBlind : null;
      if (!close(expected, rule.margins["28"].vsEarliestPercent) || !close(paired, rule.margins["28"].vsFirstEligiblePoints)) {
        throw new Error("The common-day 28th replay must reproduce its original funding-year result");
      }
    }
  };
  for (const [year, row] of Object.entries(southern)) for (const [lot, byRule] of Object.entries(row.byLot)) {
    assertReference(byRule, southernReference[year].annualVisitTest[lot].rules);
  }
  for (const [cap, funds] of Object.entries(proxy)) for (const [fund, years] of Object.entries(funds)) {
    for (const [year, row] of Object.entries(years)) for (const [lot, byRule] of Object.entries(row.byLot)) {
      assertReference(byRule, holdout.byGrossCapCents[cap][year].funds[fund][lot].rules);
    }
  }
  return { scope: "matched_month_same_mark_historical_payday_stress_not_a_payday_recommendation", phases: PHASES,
    verifiedDay28Replay: true, southern, proxy };
}

module.exports = { matchedPhasePlan, summarizePhases, summarizePhaseCeilings, summarizePhaseVisitBudget, auditAnnualPaydayTransfer };
