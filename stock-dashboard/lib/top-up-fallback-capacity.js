const { isDate } = require("./drawdown-vxn-study");
const { valueInCny } = require("./top-up-fx-attribution");

const DAY = 86400000, MIN = 100;
const MONTHS = ["2026-08", "2026-09", "2026-10"];
const PAYDAYS = [1, 14, 28], LOTS = [4000, 80000];
const EPS = 1e-10;

function allocatePending(days, budget, fallbackEnabled) {
  if (!Number.isSafeInteger(budget) || budget <= 0 || !days.length || days.some(({ date, primary, fallback, deposit }, i) =>
    !isDate(date) || (i && days[i - 1].date >= date) || typeof deposit !== "boolean" ||
    [primary, fallback].some((r) => !Number.isSafeInteger(r?.capacity) || r.capacity < 0 ||
      !Number.isSafeInteger(r.minOrder) || r.minOrder <= 0))) throw new Error("Require ordered capacity days and a cent-denominated lot");
  const principal = days.filter(({ deposit }) => deposit).length * budget;
  if (!principal || !Number.isSafeInteger(principal)) throw new Error("Require positive, fixed funding");
  let pending = 0, exposure = 0;
  const fills = [];
  for (let i = 0; i < days.length; i++) {
    const { date, primary, fallback, deposit, allowFallback = true } = days[i];
    if (deposit) pending += budget;
    for (const [fund, terms] of [["primary", primary], ...(fallbackEnabled && allowFallback ? [["fallback", fallback]] : [])]) {
      const cents = Math.min(pending, terms.capacity);
      if (cents < terms.minOrder) continue;
      pending -= cents;
      fills.push({ date, fund, cents });
    }
    if (i + 1 < days.length) exposure += pending * ((Date.parse(days[i + 1].date) - Date.parse(date)) / DAY);
  }
  const fallbackCents = fills.filter(({ fund }) => fund === "fallback").reduce((total, row) => total + row.cents, 0);
  return { principalCents: principal, investedCents: principal - pending, pendingCents: pending, fallbackCents,
    cashCalendarDays: exposure / principal, lastFill: fills.at(-1)?.date ?? null, fills };
}

function terminalValue(result, navs, mark, { common = false, fallbackFeeBps = 0 } = {}) {
  return result.pendingCents + result.fills.reduce((sum, { date, fund, cents }) => {
    const nav = common ? navs.common : navs[fund];
    const at = nav.get(date), end = nav.get(mark);
    if (!(Number.isFinite(at) && at > 0 && Number.isFinite(end) && end > 0)) throw new Error("Missing valuation for a simulated fill");
    const fee = fund === "fallback" ? 1 + fallbackFeeBps / 10000 : 1;
    return sum + cents * end / at / fee;
  }, 0);
}

function compareRoutes(plan, marks, budget) {
  const base = allocatePending(plan, budget, false);
  const routed = allocatePending(plan, budget, true);
  const matched = [base, routed].every(({ pendingCents }) => pendingCents === 0);
  const mark = plan.at(-1).date;
  const edge = (options) => matched
    ? (terminalValue(routed, marks, mark, options) / terminalValue(base, marks, mark, options) - 1) * 100
    : null;
  return { base, routed, matchedPrincipal: matched, extraPrincipalDeployedCents: routed.investedCents - base.investedCents,
    savedCashCalendarDays: base.cashCalendarDays - routed.cashCalendarDays,
    edgeCommonNdxPercent: edge({ common: true }),
    edgeByHypotheticalFallbackFeePercent: Object.fromEntries([0, 12, 50].map((fee) => [fee, edge({ fallbackFeeBps: fee })])) };
}

function fallbackFeeCeiling(comparison, navs, mark) {
  const { base, routed, matchedPrincipal } = comparison;
  if (!matchedPrincipal || !routed.fallbackCents) return { status: "not_comparable_or_unused", breakEvenBps: null };
  const baseValue = terminalValue(base, navs, mark);
  const fixedValue = terminalValue({ ...routed, fills: routed.fills.filter(({ fund }) => fund === "primary") }, navs, mark);
  const fallbackValue = terminalValue({ pendingCents: 0, fills: routed.fills.filter(({ fund }) => fund === "fallback") }, navs, mark);
  const required = baseValue - fixedValue;
  if (required <= 0) return { status: "no_finite_ceiling_on_this_ledger", breakEvenBps: null };
  if (fallbackValue < required - EPS * baseValue) return { status: "loses_even_at_zero_fee", breakEvenBps: null };
  const breakEvenBps = Math.max(0, (fallbackValue / required - 1) * 10000);
  const checked = terminalValue(routed, navs, mark, { fallbackFeeBps: breakEvenBps });
  if (Math.abs(checked - baseValue) > EPS * baseValue) throw new Error("Fallback fee breakpoint must reconcile to equal terminal value");
  return { status: "finite", breakEvenBps };
}

function routeValuationAttribution(comparison, marks, mark, basis) {
  if (!comparison.matchedPrincipal) return { status: "unmatched_principal" };
  const { base, routed } = comparison;
  const needed = [...new Set([...base.fills, ...routed.fills].map(({ date }) => date))].sort();
  const usd = needed.map((date) => ({ date, nav: basis.totalReturn.get(date) }));
  if (usd.some(({ nav }) => !(Number.isFinite(nav) && nav > 0))) return { status: "missing_total_return_fill_mark" };
  let fx;
  try {
    fx = valueInCny(usd, basis.rates);
  } catch (error) {
    if (error.message.startsWith("Missing recent FX valuation")) return { status: "missing_recent_fx_fill_mark" };
    throw error;
  }
  const indexEdge = (prices) => {
    // At equal fully deployed principal a common terminal index mark cancels.
    const units = ({ fills }) => fills.reduce((sum, { date, cents }) => sum + cents / prices.get(date), 0);
    return 10000 * Math.log(units(routed) / units(base));
  };
  const baseValue = terminalValue(base, marks, mark);
  const fund = (fee) => 10000 * Math.log(terminalValue(routed, marks, mark, { fallbackFeeBps: fee }) / baseValue);
  const priceBps = indexEdge(marks.common);
  const totalReturnBps = indexEdge(basis.totalReturn);
  const cnyBps = indexEdge(new Map(fx.cny.map(({ date, nav }) => [date, nav])));
  const fundZeroBps = fund(0);
  const components = { priceTimingLogBps: priceBps, dividendDeltaLogBps: totalReturnBps - priceBps,
    fxDeltaLogBps: cnyBps - totalReturnBps, navBasisResidualLogBps: fundZeroBps - cnyBps };
  const costs = Object.fromEntries([0, 12, 50].map((fee) => {
    const terminalLogBps = fund(fee), feeDeltaLogBps = terminalLogBps - fundZeroBps;
    const sum = Object.values(components).reduce((a, b) => a + b, feeDeltaLogBps);
    if (Math.abs(sum - terminalLogBps) > EPS || Math.abs(Math.expm1(terminalLogBps / 10000) * 100 -
        comparison.edgeByHypotheticalFallbackFeePercent[fee]) > EPS) {
      throw new Error("Fallback attribution must reconcile to the original matched comparison");
    }
    return [fee, { terminalLogBps, feeDeltaLogBps }];
  }));
  return { status: "matched_dated_fills", ...components, totalReturnCnyTimingLogBps: cnyBps,
    maximumFxAgeDays: fx.oldestAge, costs };
}

function auditRouteValuationDates(comparison, marks, through) {
  if (!comparison.matchedPrincipal) return { status: "unmatched_principal" };
  const { base, routed } = comparison;
  const fullyDeployedDate = base.lastFill > routed.lastFill ? base.lastFill : routed.lastFill;
  const dates = [...marks.primary.keys()].filter((date) => date >= fullyDeployedDate && date <= through &&
    [marks.primary.get(date), marks.fallback.get(date)].every((nav) => Number.isFinite(nav) && nav > 0)).sort();
  if (!dates.length) return { status: "no_shared_nav_marks", fullyDeployedDate };
  const outcomes = dates.map((date) => ({ date, edgePercent:
    (terminalValue(routed, marks, date) / terminalValue(base, marks, date) - 1) * 100 }));
  const count = (condition) => outcomes.filter(({ edgePercent }) => condition(edgePercent)).length;
  const min = outcomes.reduce((a, b) => a.edgePercent <= b.edgePercent ? a : b);
  const max = outcomes.reduce((a, b) => a.edgePercent >= b.edgePercent ? a : b);
  return { status: "shared_nav_marks_after_full_deployment", fullyDeployedDate, marks: outcomes.length,
    first: outcomes[0], last: outcomes.at(-1), min, max, wins: count((edge) => edge > EPS),
    losses: count((edge) => edge < -EPS), ties: count((edge) => Math.abs(edge) <= EPS) };
}

function auditFallbackOutages(plan, marks, budget, basis = null) {
  const normal = compareRoutes(plan, marks, budget);
  const mark = plan.at(-1).date;
  const affected = new Set([...normal.base.fills, ...normal.routed.fills].filter(({ fund }) => fund === "primary").map(({ date }) => date));
  const summarize = (outcome) => ({
    matchedPrincipal: outcome.matchedPrincipal, routedCents: outcome.routed.fallbackCents,
    extraPrincipalDeployedCents: outcome.extraPrincipalDeployedCents, savedCashCalendarDays: outcome.savedCashCalendarDays,
    edgeCommonNdxPercent: outcome.edgeCommonNdxPercent, edgeByHypotheticalFallbackFeePercent: outcome.edgeByHypotheticalFallbackFeePercent,
    feeCeiling: fallbackFeeCeiling(outcome, marks, mark),
    zeroFeeValuationDates: auditRouteValuationDates(outcome, marks, mark),
    ...(basis ? { attribution: routeValuationAttribution(outcome, marks, mark, basis) } : {})
  });
  const cases = [...affected].sort().map((missedDate) => {
    const scenario = (both) => plan.map((row) => row.date !== missedDate ? row : ({ ...row,
      primary: { ...row.primary, capacity: 0 }, fallback: both ? { ...row.fallback, capacity: 0 } : row.fallback }));
    return { missedDate, primaryOnly: summarize(compareRoutes(scenario(false), marks, budget)),
      sameDayBoth: summarize(compareRoutes(scenario(true), marks, budget)) };
  });
  return { scope: "one_relevant_modeled_extra_cutoff_miss_no_ordinary_change", normal: summarize(normal), cases };
}

function auditSustainedFallbackOutages(plan, marks, budget) {
  const baseFills = allocatePending(plan, budget, false).fills;
  const starts = new Set(baseFills.map(({ date }) => date));
  const eligible = plan.filter(({ primary }) => primary.capacity >= primary.minOrder);
  const mark = plan.at(-1).date;
  const caseLedger = (outage, both, gate) => plan.map((row) => {
    const count = outage.get(row.date) ?? 0;
    return { ...row, allowFallback: count >= gate,
      primary: count ? { ...row.primary, capacity: 0 } : row.primary,
      fallback: count && both ? { ...row.fallback, capacity: 0 } : row.fallback };
  });
  const valueEdge = (base, routed, date) => {
    if (![marks.primary, marks.fallback].every((series) => Number.isFinite(series.get(date)) && series.get(date) > 0)) return null;
    const baseValue = terminalValue(base, marks, date);
    return Object.fromEntries([0, 12, 50].map((fee) => [fee,
      100 * (terminalValue(routed, marks, date, { fallbackFeeBps: fee }) / baseValue - 1)]));
  };
  const compare = (outage, both, end) => {
    const basePlan = caseLedger(outage, both, 1);
    const simulate = (gatedPlan, cutoff, fallback) =>
      allocatePending(gatedPlan.filter(({ date }) => date <= cutoff), budget, fallback);
    const score = (gatedPlan, cutoff) => {
      const baseline = simulate(basePlan, cutoff, false);
      const routed = simulate(gatedPlan, cutoff, true);
      return { fundedCents: baseline.principalCents, primaryOnlyInvestedCents: baseline.investedCents,
        investedCents: routed.investedCents, fallbackCents: routed.fallbackCents,
        extraPrincipalDeployedCents: routed.investedCents - baseline.investedCents,
        bothFullyDeployed: baseline.pendingCents === 0 && routed.pendingCents === 0,
        // Unlike a matched-fill timing edge, this includes uninvested principal at par.
        wealthWithIdleCashEdgeByFeePercent: valueEdge(baseline, routed, cutoff) };
    };
    return Object.fromEntries([["immediate", basePlan], ["secondMiss", caseLedger(outage, both, 2)]]
      .map(([policy, gatedPlan]) => [policy, { atOutageEnd: score(gatedPlan, end), atCommonMark: score(gatedPlan, mark) }]));
  };
  const lengths = Object.fromEntries([2, 5, 10].map((length) => [length, eligible.flatMap((row, start) => {
    if (!starts.has(row.date) || start + length > eligible.length) return [];
    const block = eligible.slice(start, start + length);
    const outage = new Map(block.map(({ date }, i) => [date, i + 1]));
    const end = block.at(-1).date;
    return [{ firstMiss: row.date, lastMiss: end, primaryOnlyMisses: compare(outage, false, end),
      bothMiss: compare(outage, true, end) }];
  })]));
  return { scope: "consecutive_modeled_primary_opportunity_misses_no_ordinary_change", idleCashAnnualYieldPercent: 0, lengths };
}

function auditFallbackCapacity({ primaryDays, fallbackDays, primaryNav, fallbackNav, market, from, through, ordinaryCents, basis = null }) {
  const uniqueDates = (rows) => Array.isArray(rows) && rows.length > 0 &&
    rows.every(({ date }, i) => isDate(date) && (!i || date > rows[i - 1].date));
  if (![primaryDays, fallbackDays, primaryNav, fallbackNav, market].every(uniqueDates)) {
    throw new Error("Use unique ordered fund and index observations");
  }
  const navMap = (series) => new Map(series.map(({ date, nav }) => [date, nav]));
  const marks = { primary: navMap(primaryNav), fallback: navMap(fallbackNav),
    common: new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose])) };
  const primary = new Map(primaryDays.map((row) => [row.date, row]));
  const fallback = new Map(fallbackDays.map((row) => [row.date, row]));
  const calendar = [...new Set([...primary.keys(), ...fallback.keys()])]
    .filter((date) => date >= from && date <= through).sort();
  if (calendar[0] !== from || calendar.at(-1) !== through || !Number.isSafeInteger(ordinaryCents) || ordinaryCents < 0) {
    throw new Error("Require exact bounded calendar and whole-cent ordinary funding scenario");
  }
  let ordinaryPending = 0, ordinaryInvested = 0;
  const funded = new Set();
  const days = calendar.map((date) => {
    const month = date.slice(0, 7);
    const s = primary.get(date), g = fallback.get(date);
    if (MONTHS.includes(month) && !funded.has(month)) { ordinaryPending += ordinaryCents; funded.add(month); }
    const budget = s?.grossCents ?? 0, minimum = s?.minOrderCents ?? MIN;
    const request = Math.min(ordinaryPending, budget);
    const fill = request >= minimum ? request : 0;
    ordinaryPending -= fill;
    ordinaryInvested += fill;
    return { date, primary: { capacity: budget - fill, minOrder: minimum },
      fallback: { capacity: g?.noticeCap ?? 0, minOrder: MIN } };
  });
  const comparisons = Object.fromEntries(PAYDAYS.map((payday) => {
    const arrivals = MONTHS.map((month) => {
      const nominal = month + "-" + String(payday).padStart(2, "0");
      const arrived = calendar.find((date) => date >= nominal);
      if (!arrived) throw new Error("Require every nominal funding month");
      return { nominal, arrived };
    });
    const arrivalsSet = new Set(arrivals.map(({ arrived }) => arrived));
    if (arrivalsSet.size !== arrivals.length) throw new Error("Require distinct fund arrivals");
    const plan = days.map((row) => ({ ...row, deposit: arrivalsSet.has(row.date) }));
    const missedDates = [...new Set(arrivals.flatMap(({ arrived }) => {
      const first = plan.find(({ date, primary }) => date >= arrived && primary.capacity >= primary.minOrder);
      return first ? [first.date] : [];
    }))];
    const disrupted = plan.map((row) => missedDates.includes(row.date)
      ? { ...row, primary: { ...row.primary, capacity: 0 } } : row);
    const score = (timeline) => Object.fromEntries(LOTS.map((lot) => [lot, compareRoutes(timeline, marks, lot)]));
    return [payday, { arrivals, lots: score(plan),
      singleDayOutageAudit: Object.fromEntries(LOTS.map((lot) => [lot, auditFallbackOutages(plan, marks, lot, basis)])),
      sustainedOutageAudit: Object.fromEntries(LOTS.map((lot) => [lot, auditSustainedFallbackOutages(plan, marks, lot)])),
      syntheticMissedPrimaryDay: { missedDates, lots: score(disrupted) } }];
  }));
  return { scope: "historical_same_index_distinct_funds_hypothetical_no_orders", from, through, ordinaryInvested, ordinaryPending,
    modeledDates: calendar.length, comparisons };
}

module.exports = { auditFallbackCapacity, allocatePending, compareRoutes, fallbackFeeCeiling, auditFallbackOutages,
  routeValuationAttribution, auditRouteValuationDates, auditSustainedFallbackOutages };
