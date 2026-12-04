const { configureCapacity } = require("./qdii-southern-terms-replay");
const { fundingDates } = require("./top-up-short-wait");
const { fillTrace } = require("./top-up-burst-study");
const { costExposure, netEdge } = require("./top-up-joint-friction");

const LEGS = [
  { name: "twoDays", delay: 2 },
  { name: "fiveDays", delay: 5 },
  { name: "lowerCloseOrFive", delay: 5, lowerClose: true }
];
const PREMIUM_BPS = 10;
const STANDARD_PAYDAYS = [1, 14, 28];
const ALL_PAYDAYS = Array.from({ length: 28 }, (_, i) => i + 1);
const fundingMonth = ({ scheduledDate }) => scheduledDate.slice(0, 7);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const visits = (xs) => xs.filter((n) => n > 0).length;
const buy = (pending, { headroom, minOrderCents }) => {
  const amount = Math.min(pending, headroom);
  return amount >= minOrderCents ? amount : 0;
};
const knownClose = ({ date, priorCloseDate, priorClose }) =>
  typeof priorCloseDate === "string" && priorCloseDate < date && Number.isFinite(priorClose) && priorClose > 0;

function sparseQueueTrace(plan, budgetCents, rule, excludedYear = null) {
  let pending = 0, basePending = 0, awaitingFirstFill = false, current = null, fundingYear = null;
  const requested = [], used = new Set();
  const amounts = plan.map((row, i) => {
    const newFundingDuringHold = row.deposit && current !== null;
    if (row.deposit) {
      awaitingFirstFill = pending === 0 && basePending === 0 && !current;
      fundingYear = (row.scheduledDate ?? row.date).slice(0, 4);
      pending += budgetCents;
      basePending += budgetCents;
    }
    const early = buy(basePending, row);
    basePending -= early;
    if (early && awaitingFirstFill) {
      awaitingFirstFill = false;
      if (fundingYear !== excludedYear && !used.has(fundingYear) && knownClose(row) && row.bucket === "drop") {
        used.add(fundingYear);
        current = { fundingYear, start: row.date, signalCloseDate: row.priorCloseDate, anchor: row.priorClose, until: i + rule.delay };
      }
    }
    if (current) {
      const lower = rule.lowerClose && knownClose(row) && row.priorCloseDate > current.signalCloseDate && row.priorClose < current.anchor;
      if (i < current.until && !lower && !newFundingDuringHold) return 0;
      requested.push({ fundingYear: current.fundingYear, start: current.start, release: row.date,
        reason: i === current.until ? "deadline" : newFundingDuringHold ? "new_funding" : "lower_prior_close" });
      current = null;
    }
    const amount = buy(pending, row);
    pending -= amount;
    return amount;
  });
  if (current) requested.push({ fundingYear: current.fundingYear, start: current.start, release: null, reason: null });
  return { amounts, requested };
}

function scorePath(plan, baseline, candidate, delay) {
  let early = 0, later = 0;
  const prefix = [], misses = [];
  plan.forEach(({ date }, i) => {
    early += baseline[i];
    later += candidate[i];
    prefix.push(early);
    if (later > early || later < (prefix[i - delay] ?? 0)) misses.push(date);
  });
  const baselineOrderDates = visits(baseline), candidateOrderDates = visits(candidate);
  const failures = [...(early !== later ? ["unmatched_principal"] : []), ...(misses.length ? ["fifo_deadline"] : []),
    ...(candidateOrderDates > baselineOrderDates ? ["extra_order_dates"] : [])];
  const exposure = costExposure(plan.map(({ date, nav }, i) => ({ date, nav, earliestCents: baseline[i], candidateCents: candidate[i] })));
  return { baselineOrderDates, candidateOrderDates, extraDates: exposure.extraDates, investedCents: later,
    failures, firstMiss: misses[0] ?? null,
    edgePercent: failures.length ? null : netEdge(100 * (exposure.candidateUnits / exposure.earliestUnits - 1),
      exposure.movedUnits / exposure.earliestUnits, 0, PREMIUM_BPS, 0) };
}

function replaySparseQueue(days, lots, budgetCents, protocol, markIndex = lots.at(-1)?.index + protocol.waitSessions) {
  if (!lots.length) return null;
  if (!Number.isInteger(markIndex) || markIndex < lots.at(-1).index + protocol.waitSessions || !days[markIndex]) {
    throw new Error("Use a mature shared settlement mark");
  }
  const dates = new Map(lots.map(({ date, scheduledDate }) => [date, scheduledDate]));
  const plan = days.slice(lots[0].index, markIndex + 1)
    .map((day, i) => ({ ...day, i, deposit: dates.has(day.date), scheduledDate: dates.get(day.date) }));
  const base = fillTrace(plan, budgetCents, protocol);
  if (base.invested !== lots.length * budgetCents) return { status: "unsettled_earliest" };
  const policies = Object.fromEntries(LEGS.map((rule) => {
    const score = (excludedYear) => {
      const { amounts, requested } = sparseQueueTrace(plan, budgetCents, rule, excludedYear);
      return { ...scorePath(plan, base.amounts, amounts, rule.delay), requested,
        changedOrderDates: sum(amounts.map((n, i) => Number(n !== base.amounts[i]))) };
    };
    const result = score();
    const omissions = result.requested.map(({ fundingYear }) => ({ fundingYear, ...score(fundingYear) }));
    return [rule.name, { ...result, omitOneActionYearWorstEdgePercent: omissions.length && omissions.every(({ edgePercent }) => edgePercent !== null)
      ? Math.min(...omissions.map(({ edgePercent }) => edgePercent)) : null }];
  }));
  return { status: "replayed", funded: lots.length, mark: plan.at(-1).date, principalCents: base.invested, policies };
}

function matchedSparseFunding(rows, waitSessions, { from = "", allPaydays = false } = {}) {
  const paydays = allPaydays ? ALL_PAYDAYS : STANDARD_PAYDAYS;
  const schedules = paydays.map((day) =>
    fundingDates(rows, day).filter(({ index, scheduledDate }) => scheduledDate >= from && rows[index + waitSessions]));
  const calendar = schedules.map((lots) => new Set(lots.map(fundingMonth)));
  const months = [...calendar[0]].filter((month) => calendar.every((set) => set.has(month)));
  if (!months.length) throw new Error("Need mature modeled funding across all tested schedules");
  const common = new Set(months);
  const lots = schedules.map((schedule) => schedule.filter((lot) => common.has(fundingMonth(lot))));
  const markIndex = Math.max(...lots.map((schedule) => schedule.at(-1).index)) + waitSessions;
  return { months, markIndex, lotsByPayday: Object.fromEntries(paydays.map((day, i) => [day, lots[i]])) };
}

function summarizeSparsePaydays(panel, requiredEdgePercent) {
  return Object.fromEntries(LEGS.map(({ name }) => {
    const byDay = new Map(ALL_PAYDAYS.map((day) => [day, panel.map((bySchedule) => bySchedule[day]?.policies?.[name])]));
    const legs = [...byDay.values()].flat();
    const priced = legs.filter((leg) => Number.isFinite(leg?.edgePercent));
    const range = (xs) => xs.length ? [Math.min(...xs), Math.max(...xs)] : null;
    const omit = priced.map(({ omitOneActionYearWorstEdgePercent }) => omitOneActionYearWorstEdgePercent).filter(Number.isFinite);
    const positive = ALL_PAYDAYS.filter((day) => byDay.get(day).every((leg) => leg?.edgePercent > 1e-8));
    return [name, { lanes: legs.length, unpriced: legs.length - priced.length, requested: legs.filter((leg) => leg?.requested.length).length,
      edgeRangePercent: range(priced.map(({ edgePercent }) => edgePercent)), omittedYearEdgeRangePercent: range(omit),
      allLanesPositivePaydays: positive,
      allLanesPositiveAfterOmissionPaydays: positive.filter((day) => byDay.get(day).every((leg) => leg?.omitOneActionYearWorstEdgePercent > 1e-8)),
      allLanesAtReferencePaydays: positive.filter((day) => byDay.get(day).every((leg) => leg?.edgePercent >= requiredEdgePercent)) }];
  }));
}

function auditSouthernSparseQueue(rows, protocol, { from, recentFrom, allPaydays = false }) {
  const scenarios = Object.fromEntries(["announced", "constant200"].map((mode) => {
      const days = configureCapacity(rows, protocol, mode);
      const paydays = allPaydays ? ALL_PAYDAYS : STANDARD_PAYDAYS;
      const common = allPaydays && {
        all: matchedSparseFunding(days, protocol.waitSessions, { from, allPaydays }),
        recent: matchedSparseFunding(days, protocol.waitSessions, { from: recentFrom, allPaydays })
      };
      return [mode, [...new Set([protocol.budgetCents, 40000, 80000])].map((budgetCents) => ({ budgetCents,
        bySchedule: Object.fromEntries(paydays.map((day) => {
          if (common) return [day, Object.fromEntries(Object.entries(common).map(([key, { lotsByPayday, markIndex }]) =>
            [key, replaySparseQueue(days, lotsByPayday[day], budgetCents, protocol, markIndex)]))];
          const lots = fundingDates(days, day).filter(({ scheduledDate, index }) => scheduledDate >= from && days[index + protocol.waitSessions]);
          return [day, { all: replaySparseQueue(days, lots, budgetCents, protocol),
            recent: replaySparseQueue(days, lots.filter(({ scheduledDate }) => scheduledDate >= recentFrom), budgetCents, protocol) }];
        })) }))];
    }));
  const summary = allPaydays ? Object.fromEntries(["all", "recent"].map((key) => [key, summarizeSparsePaydays(
    Object.values(scenarios).flatMap((lots) => lots.map(({ bySchedule }) => Object.fromEntries(
      Object.entries(bySchedule).map(([day, windows]) => [day, windows[key]])))), protocol.minRelativeEdgePercent)])) : null;
  return { scope: "one_new_lot_hold_per_funding_year_prior_close_only_no_additional_order_dates",
    premiumBps: PREMIUM_BPS, ...(summary ? { allPaydaySummary: summary } : {}), scenarios };
}

module.exports = { auditSouthernSparseQueue, matchedSparseFunding, summarizeSparsePaydays, replaySparseQueue, sparseQueueTrace, scorePath };
