const { createHash } = require("node:crypto");
const { prepareExtraAllocation, simulateExtraAllocation } = require("./extra-allocation-study");

const FUNDING = { monthly: 1, quarterly: 3, annualJanuary: 12, annualOctober: 12, irregularQuarterly: 3 };
const POLICIES = ["arrival", "calendarReserve", "review15And20", "review10To20", "monthly10"];
const SEEDS = Array.from({ length: 12 }, (_, i) => i + 1);
const HORIZONS = [5, 10];
const DAY_MS = 86_400_000;
const EPSILON = 1e-8;
const startYear = (year) => `${year}-01-01`;
const mean = (rows) => rows.length ? rows.reduce((sum, x) => sum + x, 0) / rows.length : null;
const round = (v) => v === null ? null : Number(v.toFixed(4));

function monthBounds(year, month) {
  return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
}

function plannedDates(fromYear, years, kind, seed) {
  const plan = [];
  for (let year = fromYear; year < fromYear + years; year++) {
    const months = kind === "annualJanuary" ? [0] : kind === "annualOctober" ? [9] :
      Array.from({ length: 12 / FUNDING[kind] }, (_, i) => i * FUNDING[kind]);
    for (const month of months) {
      const start = monthBounds(year, month);
      const end = monthBounds(year, month + (FUNDING[kind] === 3 ? 3 : 1));
      const offset = kind === "irregularQuarterly" ? createHash("sha256")
        .update(`top-up-funding-v1:${seed}:${year}:${month}`).digest().readUInt32BE() % 75 : 0;
      const date = new Date(Date.parse(start) + offset * DAY_MS).toISOString().slice(0, 10);
      plan.push({ date, before: end });
    }
  }
  return plan;
}

function realizeFundingDates(days, plan) {
  const dates = new Set();
  let i = 0;
  for (const { date, before } of plan) {
    while (days[i]?.date < date) i++;
    const match = days[i++];
    if (!match || match.date >= before) return null;
    dates.add(match.date);
  }
  return dates;
}

function planFunding(days, fromYear, years, kind, seed) {
  return realizeFundingDates(days, plannedDates(fromYear, years, kind, seed));
}

function planAnnualFundingMonth(days, fromYear, years, month) {
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new Error("Annual funding month must be 1 through 12");
  const plan = Array.from({ length: years }, (_, i) =>
    ({ date: monthBounds(fromYear + i, month - 1), before: monthBounds(fromYear + i, month) }));
  return realizeFundingDates(days, plan);
}

function compareRuns(outcomes) {
  const reference = outcomes.arrival;
  return Object.fromEntries(POLICIES.map((key) => [key, {
    terminalDeltaPercent: (outcomes[key].endingValueCents / reference.endingValueCents - 1) * 100,
    drawdownDeltaPoints: outcomes[key].maxDrawdownPercent - reference.maxDrawdownPercent,
    uninvestedPrincipalPercent: (1 - outcomes[key].investedCents / outcomes[key].contributions) * 100
  }]));
}

function annualLagCheck(signal, run) {
  const lags = signal.releaseLags;
  if (lags.some((lag) => !Number.isInteger(lag))) throw new Error("An annual reserve has not reached its release deadline");
  const controls = lags.slice(1).map((_, i) => {
    const offset = i + 1;
    return run("calendarReserve", [...lags.slice(offset), ...lags.slice(0, offset)]);
  });
  if (controls.some((row) => row.status !== "scored")) return null;
  const reference = mean(controls.map((row) => row.endingValueCents));
  return { shifts: controls.length, terminalDeltaPercent: (signal.endingValueCents / reference - 1) * 100,
    maxAbsoluteCashDaysGap: Math.max(...controls.map((row) =>
      Math.abs(row.cashDealingDaysPerFundedUnit - signal.cashDealingDaysPerFundedUnit))) };
}

function evaluateFunding(days, nav, rule, year, years, kind) {
  const until = startYear(year + years);
  const fundingDays = days.filter((day) => day.date < until);
  const cohorts = kind === "irregularQuarterly" ? SEEDS : [0];
  const runs = [];
  const budgetCents = rule.budgetCents * FUNDING[kind];
  const annual = FUNDING[kind] === 12;
  for (const seed of cohorts) {
    const deposits = planFunding(fundingDays, year, years, kind, seed);
    if (!deposits) return { status: "missing_funding_session" };
    const path = days.map((day) => ({ ...day, deposit: deposits.has(day.date) }));
    const data = { rows: nav, endIndex: path.at(-1).navIndex };
    const run = (key, delayPlan) => simulateExtraAllocation(key, path, data,
      { ...rule, budgetCents, delayPlan, trackSchedule: annual && (key === "monthly10" || delayPlan !== undefined) });
    const outcomes = Object.fromEntries(POLICIES.map((key) => [key, run(key)]));
    if (Object.values(outcomes).some((row) => row.status !== "scored")) return { status: "unknown_quota" };
    const fundedCents = years * 12 * rule.budgetCents;
    if (deposits.size * budgetCents !== fundedCents || Object.values(outcomes).some((r) => r.contributions !== fundedCents)) {
      throw new Error("Funding ledger did not preserve total cash flows");
    }
    runs.push({ seed, metrics: compareRuns(outcomes), ...(annual ? { annualLag: annualLagCheck(outcomes.monthly10, run) } : {}) });
  }
  return { status: "scored", scheduledDeposits: years * 12 / FUNDING[kind], runs,
    policies: Object.fromEntries(POLICIES.map((key) => [key, Object.fromEntries(Object.keys(runs[0].metrics[key]).map((metric) =>
      [metric, mean(runs.map(({ metrics }) => metrics[key][metric]))]))])) };
}

function disjoint(rows) {
  let end = "";
  return rows.filter((row) => {
    if (row.from <= end) return false;
    end = row.mark;
    return true;
  });
}

function summarize(rows, kind) {
  const usable = rows.filter((row) => row.funding[kind].status === "scored");
  const lagChecks = usable.map((row) => row.funding[kind].runs[0].annualLag).filter(Boolean);
  return {
    windows: usable.length, excludedWindows: rows.length - usable.length,
    ...(FUNDING[kind] === 12 ? { annualLagDiagnostic: { windows: lagChecks.length,
      monthly10MeanTerminalDeltaPercent: round(mean(lagChecks.map((c) => c.terminalDeltaPercent))),
      maxAbsoluteCashDaysGap: lagChecks.length ? round(Math.max(...lagChecks.map((c) => c.maxAbsoluteCashDaysGap))) : null } } : {}),
    policies: Object.fromEntries(POLICIES.map((key) => {
      const metrics = usable.map((row) => row.funding[kind].policies[key]);
      const deltas = metrics.map((m) => m.terminalDeltaPercent);
      return [key, {
        meanTerminalDeltaPercent: round(mean(deltas)),
        worstTerminalDeltaPercent: deltas.length ? round(Math.min(...deltas)) : null,
        betterWindows: deltas.filter((d) => d > EPSILON).length,
        meanDrawdownDeltaPoints: round(mean(metrics.map((m) => m.drawdownDeltaPoints))),
        meanUninvestedPrincipalPercent: round(mean(metrics.map((m) => m.uninvestedPrincipalPercent)))
      }];
    }))
  };
}

function summarizePhases(windows, kind, years) {
  const phases = Array.from({ length: years + 1 }, (_, i) => summarize(disjoint(windows.slice(i)), kind))
    .filter((row) => row.windows >= 2);
  return Object.fromEntries(POLICIES.map((key) => {
    const means = phases.map((p) => p.policies[key].meanTerminalDeltaPercent);
    return [key, { phases: means.length,
      lowestMeanPercent: means.length ? Math.min(...means) : null,
      highestMeanPercent: means.length ? Math.max(...means) : null }];
  }));
}

function buildTopUpFundingStudy(options) {
  const { open, observedPrices, rule } = prepareExtraAllocation(options);
  const { fromYear, through, waitSessions } = rule;
  const horizons = HORIZONS.map((years) => {
    const windows = [];
    const skipped = [];
    for (let year = fromYear; startYear(year + years) <= through; year++) {
      const from = startYear(year), until = startYear(year + years);
      const first = open.findIndex((row) => row.date >= from);
      const cutoff = open.findIndex((row) => row.date >= until);
      if (first < 0 || cutoff < 0 || !open[cutoff - 1 + waitSessions]) {
        skipped.push({ from, reason: "settlement_not_mature" });
        continue;
      }
      const days = open.slice(first, cutoff + waitSessions);
      const funding = Object.fromEntries(Object.keys(FUNDING).map((kind) =>
        [kind, evaluateFunding(days, observedPrices, rule, year, years, kind)]));
      windows.push({ from, until, mark: days.at(-1).date, funding });
    }
    const paperHoldout = windows.filter((row) => row.from >= startYear(rule.testYear));
    return { years, windows, skipped, results: Object.fromEntries(Object.keys(FUNDING).map((kind) => [kind, {
      rolling: summarize(windows, kind), disjoint: summarize(disjoint(windows), kind),
      disjointAfterTestStart: summarize(disjoint(paperHoldout), kind), phaseSensitivity: summarizePhases(windows, kind, years)
    }])) };
  });
  return { version: "top-up-funding-v1", rule: { ...rule, irregularSeeds: SEEDS }, horizons };
}

module.exports = { buildTopUpFundingStudy, plannedDates, planFunding, planAnnualFundingMonth };
