const test = require("node:test");
const assert = require("node:assert/strict");
const { allocatePending, compareRoutes, fallbackFeeCeiling, auditFallbackOutages, routeValuationAttribution,
  auditRouteValuationDates, auditSustainedFallbackOutages } = require("../lib/top-up-fallback-capacity");

const dates = ["2030-01-04", "2030-01-07", "2030-01-08"];
const row = (i, primary, fallback, deposit = false) => ({ date: dates[i], deposit,
  primary: { capacity: primary, minOrder: 100 }, fallback: { capacity: fallback, minOrder: 100 } });
const map = (...values) => new Map(dates.map((date, i) => [date, values[i]]));

test("the fallback is used only for funded cash left after the primary, preserving cent and capacity limits", () => {
  const plan = [row(0, 350, 0, true), row(1, 350, 200), row(2, 1000, 1000)];
  const result = allocatePending(plan, 1000, true);
  assert.equal(result.principalCents, 1000);
  assert.equal(result.investedCents, 1000);
  assert.equal(result.fallbackCents, 200);
  assert.deepEqual(result.fills.map(({ cents }) => cents), [350, 350, 200, 100]);
  assert.ok(Math.abs(result.cashCalendarDays - 2.05) < 1e-9);
});

test("a common index reprice isolates timing from fund-specific marks and hypothetical route fees", () => {
  const plan = [row(0, 600, 400, true), row(1, 1000, 0), row(2, 0, 0)];
  const navs = { common: map(1, 1, 2), primary: map(1, 1, 2), fallback: map(0.5, 1, 2) };
  const result = compareRoutes(plan, navs, 1000);
  assert.equal(result.matchedPrincipal, true);
  assert.equal(result.edgeCommonNdxPercent, 0);
  assert.ok(Math.abs(result.edgeByHypotheticalFallbackFeePercent[0] - 40) < 1e-9);
  assert.ok(result.edgeByHypotheticalFallbackFeePercent[50] < result.edgeByHypotheticalFallbackFeePercent[12]);
  assert.ok(Math.abs(result.savedCashCalendarDays - 1.2) < 1e-9);
});

test("no fee or timing edge is inferred when holding cash differs or an order misses minimum", () => {
  const plan = [row(0, 0, 80, true), row(1, 600, 600), row(2, 0, 0)];
  const result = compareRoutes(plan, {}, 1000);
  assert.equal(result.matchedPrincipal, false);
  assert.equal(result.base.pendingCents, 400);
  assert.equal(result.routed.pendingCents, 0);
  assert.equal(result.extraPrincipalDeployedCents, 400);
  assert.equal(result.edgeCommonNdxPercent, null);
  assert.deepEqual(result.edgeByHypotheticalFallbackFeePercent, { 0: null, 12: null, 50: null });
});

test("fee ceiling reprices the fixed fallback portion exactly, and simultaneous outages remove same-day access", () => {
  const plan = [row(0, 600, 400, true), row(1, 1000, 0), row(2, 1000, 0)];
  const navs = { common: map(1, 1, 2), primary: map(1, 1, 2), fallback: map(0.5, 1, 2) };
  const r = auditFallbackOutages(plan, navs, 1000);
  assert.deepEqual(r.normal.feeCeiling, { status: "finite", breakEvenBps: 10000 });
  assert.equal(r.cases.length, 2);
  const first = r.cases[0];
  assert.equal(first.primaryOnly.routedCents, 400);
  assert.ok(first.primaryOnly.savedCashCalendarDays > 0);
  assert.equal(first.sameDayBoth.routedCents, 0);
  assert.equal(first.sameDayBoth.savedCashCalendarDays, 0);
  const pricey = { ...navs, fallback: map(2, 1, 2) };
  assert.deepEqual(fallbackFeeCeiling(compareRoutes(plan, pricey, 1000), pricey, dates[2]),
    { status: "loses_even_at_zero_fee", breakEvenBps: null });
});

test("valuation attribution needs only entry index and FX marks; fees and residual reconcile to the original comparison", () => {
  const plan = [row(0, 600, 400, true), row(1, 1000, 0), row(2, 0, 0)];
  const navs = { common: map(1, 1, 2), primary: map(1, 1, 2), fallback: map(0.5, 1, 2) };
  const pair = compareRoutes(plan, navs, 1000);
  const basis = { totalReturn: new Map([[dates[0], 1], [dates[1], 2]]),
    rates: [{ date: dates[0], cnyPerUsd: 2 }, { date: dates[1], cnyPerUsd: 1 }] };
  const result = routeValuationAttribution(pair, navs, dates[2], basis);
  assert.equal(result.status, "matched_dated_fills");
  assert.equal(result.priceTimingLogBps, 0);
  assert.ok(result.dividendDeltaLogBps > 0);
  assert.equal(result.totalReturnCnyTimingLogBps, 0);
  assert.ok(result.navBasisResidualLogBps > 0);
  assert.ok(result.costs[50].feeDeltaLogBps < 0);
  assert.deepEqual(routeValuationAttribution(pair, navs, dates[2], { ...basis, rates: [{ date: dates[2], cnyPerUsd: 1 }] }),
    { status: "missing_recent_fx_fill_mark" });
});

test("marks are paired after both routes finish, bounded by the snapshot, and can reverse the fixed fills' edge", () => {
  const plan = [row(0, 600, 400, true), row(1, 1000, 0), row(2, 0, 0)];
  const navs = { common: map(1, 1, 1), primary: map(1, 1, 1), fallback: map(1, 2, 0.5) };
  navs.primary.set("2030-01-09", 1);
  navs.fallback.set("2030-01-09", 20);
  const pair = compareRoutes(plan, navs, 1000);
  const scan = auditRouteValuationDates(pair, navs, dates[2]);
  assert.equal(scan.status, "shared_nav_marks_after_full_deployment");
  assert.equal(scan.fullyDeployedDate, dates[1]);
  assert.equal(scan.marks, 2);
  assert.equal(scan.wins, 1);
  assert.equal(scan.losses, 1);
  assert.equal(scan.ties, 0);
  assert.deepEqual(scan.max, scan.first);
  assert.deepEqual(scan.min, scan.last);
  assert.equal(scan.last.edgePercent, pair.edgeByHypotheticalFallbackFeePercent[0]);
  navs.fallback.delete(dates[1]);
  assert.equal(auditRouteValuationDates(pair, navs, dates[2]).marks, 1);
  assert.deepEqual(auditRouteValuationDates(pair, navs, dates[1]),
    { status: "no_shared_nav_marks", fullyDeployedDate: dates[1] });
  assert.deepEqual(auditRouteValuationDates({ matchedPrincipal: false }, {}, dates[2]), { status: "unmatched_principal" });
});

test("sustained misses count cash as cash and a second-miss policy cannot use the first cutoff", () => {
  const plan = [row(0, 1000, 400, true), row(1, 1000, 1000), row(2, 1000, 1000)];
  const marks = { primary: map(1, 1, 1), fallback: map(2, 1, 1) };
  const { lengths } = auditSustainedFallbackOutages(plan, marks, 1000);
  assert.equal(lengths[2].length, 1);
  assert.equal(lengths[5].length, 0);
  const { primaryOnlyMisses, bothMiss, lastMiss } = lengths[2][0];
  assert.equal(lastMiss, dates[1]);
  const early = primaryOnlyMisses.immediate.atOutageEnd;
  assert.equal(early.primaryOnlyInvestedCents, 0);
  assert.equal(early.extraPrincipalDeployedCents, 1000);
  assert.equal(early.bothFullyDeployed, false);
  assert.ok(Math.abs(early.wealthWithIdleCashEdgeByFeePercent[0] + 20) < 1e-9);
  assert.equal(primaryOnlyMisses.secondMiss.atOutageEnd.wealthWithIdleCashEdgeByFeePercent[0], 0);
  assert.ok(primaryOnlyMisses.secondMiss.atOutageEnd.wealthWithIdleCashEdgeByFeePercent[12] < 0);
  assert.equal(primaryOnlyMisses.immediate.atCommonMark.bothFullyDeployed, true);
  assert.equal(bothMiss.immediate.atOutageEnd.investedCents, 0);
  assert.equal(bothMiss.secondMiss.atCommonMark.fallbackCents, 0);
  assert.equal(bothMiss.secondMiss.atCommonMark.wealthWithIdleCashEdgeByFeePercent[0], 0);
});

test("sustained misses use eligible opportunity dates, not intervening closed days, and omit a missing paired mark", () => {
  const plan = [row(0, 1000, 400, true), row(1, 0, 1000), row(2, 1000, 1000)];
  const marks = { primary: map(1, 1, 1), fallback: map(1, 1, NaN) };
  const { lengths } = auditSustainedFallbackOutages(plan, marks, 1000);
  const outage = lengths[2][0];
  assert.equal(outage.lastMiss, dates[2]);
  assert.equal(outage.bothMiss.immediate.atOutageEnd.investedCents, 0);
  assert.equal(outage.primaryOnlyMisses.secondMiss.atOutageEnd.wealthWithIdleCashEdgeByFeePercent, null);
  assert.equal(outage.primaryOnlyMisses.secondMiss.atOutageEnd.investedCents, 1000);
});
