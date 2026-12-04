const { fillTrace } = require("./top-up-burst-study");

const EPS = 1e-8;
const POLICIES = ["earliest", "withVxn", "withRelative"];
const FIXED_CAP = 20000;

function fixedExtraHeadroom(rows) {
  return rows.map((row) => {
    const ordinary = row.grossCents - row.headroom;
    if (!Number.isSafeInteger(ordinary) || ordinary < 0 || ordinary > FIXED_CAP) {
      throw new Error("Cannot change extra capacity while preserving that day's ordinary contribution");
    }
    return { ...row, headroom: FIXED_CAP - ordinary };
  });
}

function decomposeTransferEdge(cells) {
  const logs = Object.fromEntries(Object.entries(cells).map(([key, ratio]) => [key, 10000 * Math.log(ratio)]));
  const baselineLogBps = logs.fixedCathay;
  const quotaDeltaLogBps = logs.announcedCathay - baselineLogBps;
  const navDeltaLogBps = logs.fixedSouthern - baselineLogBps;
  const interactionLogBps = logs.announcedSouthern - baselineLogBps - quotaDeltaLogBps - navDeltaLogBps;
  return { edgePercent: Object.fromEntries(Object.entries(cells).map(([key, ratio]) => [key, (ratio - 1) * 100])),
    baselineLogBps, quotaDeltaLogBps, navDeltaLogBps, interactionLogBps };
}

function auditFiveDayTransferMatrix({ rows, deposits, lags, budgetCents, protocol, alternateNav, comparisons }) {
  const principal = budgetCents * deposits.length;
  const deposited = new Set(deposits.map(({ index }) => index));
  if (deposited.size !== deposits.length || !principal) throw new Error("Require unchanged monthly deposits and positive principal");
  const plan = rows.slice(deposits[0].index).map((row, i) => ({ ...row, i, deposit: deposited.has(row.index) }));
  const alternate = plan.map(({ date }) => alternateNav.get(date));
  if (alternate.some((nav) => !Number.isFinite(nav) || nav <= 0)) return { status: "missing_paired_nav" };
  const scenarios = { announced: plan, fixed: fixedExtraHeadroom(plan) };
  const allocations = Object.fromEntries(Object.entries(scenarios).map(([key, timeline]) => [key,
    Object.fromEntries(POLICIES.map((policy) => [policy, fillTrace(timeline, budgetCents, protocol, lags[policy])]))]));
  if (Object.values(allocations).some((version) => Object.values(version).some(({ invested }) => invested !== principal))) {
    return { status: "unmatched_principal" };
  }
  const value = (trace, navs) => trace.amounts.reduce((sum, amount, i) => sum + amount / (1 + protocol.purchaseFeeBps / 10000) /
    navs[i] * navs.at(-1), 0);
  const marks = { Southern: plan.map(({ nav }) => nav), Cathay: alternate };
  const totals = Object.fromEntries(Object.entries(allocations).flatMap(([terms, policies]) => Object.entries(marks).map(([name, nav]) =>
    [terms + name, Object.fromEntries(Object.entries(policies).map(([policy, trace]) => [policy, value(trace, nav)]))])));
  for (const policy of POLICIES) {
    const reproduced = totals.announcedSouthern[policy];
    if (Math.abs(reproduced - comparisons[policy].queuedValueCents) > EPS * reproduced) {
      throw new Error("Announced Southern valuation must reproduce the original shared queue");
    }
  }
  const against = (control) => decomposeTransferEdge(Object.fromEntries(Object.entries(totals)
    .map(([key, policies]) => [key, policies.withRelative / policies[control]])));
  return { status: "paired_nav_and_extra_capacity", pairedDates: plan.length,
    quotaChangedFillDays: Object.fromEntries(POLICIES.map((policy) => [policy,
      allocations.announced[policy].amounts.filter((amount, i) => amount !== allocations.fixed[policy].amounts[i]).length])),
    versusEarliest: against("earliest"), versusVxn: against("withVxn") };
}

module.exports = { auditFiveDayTransferMatrix, fixedExtraHeadroom };
