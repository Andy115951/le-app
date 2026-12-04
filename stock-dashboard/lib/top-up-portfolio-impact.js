const { prepareExtraAllocation, simulateExtraAllocation } = require("./extra-allocation-study");
const { planFunding, planAnnualFundingMonth } = require("./top-up-funding-study");

const POLICIES = ["arrival", "calendarReserve", "review15And20", "review10To20", "monthly10"];
const FUNDING = { monthly: 1, annualJanuary: 12, irregularQuarterly: 3 };
const SEEDS = Array.from({ length: 12 }, (_, i) => i + 1);
const HORIZONS = [5, 10];
const ANNUAL_MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);
const sweepKey = (month) => `annual-${month}-25-24`;
const startYear = (year) => `${year}-01-01`;
const mean = (v) => v.length ? v.reduce((sum, x) => sum + x, 0) / v.length : null;
const round = (v) => v === null ? null : Number(v.toFixed(4));
const EPSILON = 1e-8;
const SCREEN_SLEEVE_EDGE_BPS = 50;

function combine(coreTerminal, initialTerminal, extraReference, extraCandidate) {
  const baseline = coreTerminal + initialTerminal + extraReference;
  return {
    referenceWholeTerminalCents: baseline,
    extraOnlyDeltaPercent: (extraCandidate / extraReference - 1) * 100,
    wholePortfolioDeltaBps: (extraCandidate - extraReference) / baseline * 10_000,
    referenceExtraWeightPercent: extraReference / baseline * 100,
    screenSleeveEdgeAsPortfolioBps: extraReference / baseline * SCREEN_SLEEVE_EDGE_BPS
  };
}

function outcomes(plan, nav, rule, budgetCents, policies) {
  const data = { rows: nav, endIndex: plan.at(-1).navIndex };
  return Object.fromEntries(policies.map((key) =>
    [key, simulateExtraAllocation(key, plan, data, { ...rule, budgetCents })]));
}

function allocateCoreHeadroom(days, budgetCents, minOrderCents) {
  let ready = 0;
  let consumed = 0;
  if (days.some((day) => day.headroom === null)) return null;
  const remainingDays = days.map((day) => {
    if (day.deposit) ready += budgetCents;
    const request = Math.min(ready, day.headroom);
    const filled = request >= minOrderCents ? request : 0;
    ready -= filled;
    consumed += filled;
    return { ...day, headroom: day.headroom - filled };
  });
  return { remainingDays, consumed, uninvested: ready };
}

function combineWindow({ days, nav, rule, year, years, extraPercent, startingMonths, mode, annualMonth, core, coreAtFundingEnd }) {
  const cutoff = startYear(year + years);
  const depositDays = days.filter(({ date }) => date < cutoff);
  const seeds = mode === "irregularQuarterly" ? SEEDS : [0];
  const baseBudget = Math.floor(rule.budgetCents * extraPercent / 100);
  const initialTerminal = startingMonths * rule.budgetCents * nav[days.at(-1).navIndex].nav / nav[days[0].navIndex].nav;
  const runs = [];
  for (const seed of seeds) {
    const dates = annualMonth === undefined ? planFunding(depositDays, year, years, mode, seed) :
      planAnnualFundingMonth(depositDays, year, years, annualMonth);
    if (!dates) return null;
    if (dates.size * FUNDING[mode] !== years * 12) throw new Error("Unexpected extra cash flow count");
    const plan = days.map((day) => ({ ...day, deposit: dates.has(day.date) }));
    const result = outcomes(plan, nav, rule, baseBudget * FUNDING[mode], POLICIES);
    const atFundingEnd = coreAtFundingEnd ? outcomes(plan.slice(0, depositDays.length), nav, rule,
      baseBudget * FUNDING[mode], POLICIES) : null;
    const extraPrincipal = baseBudget * years * 12;
    if (Object.values(result).some((row) => row.status !== "scored" || row.contributions !== extraPrincipal)) {
      throw new Error("Each extra strategy must receive identical external cash");
    }
    runs.push(Object.fromEntries(POLICIES.map((key) => [key, { ...combine(core.endingValueCents, initialTerminal,
      result.arrival.endingValueCents, result[key].endingValueCents),
      extraUninvestedPrincipalPercent: (1 - result[key].investedCents / extraPrincipal) * 100,
      coreUninvestedPrincipalPercent: (1 - core.investedCents / core.contributions) * 100,
      ...(atFundingEnd ? {
        extraUninvestedAtFundingEndPercent: (1 - atFundingEnd[key].investedCents / extraPrincipal) * 100,
        coreUninvestedAtFundingEndPercent: (1 - coreAtFundingEnd.investedCents / core.contributions) * 100
      } : {}) }])));
  }
  return Object.fromEntries(POLICIES.map((key) => [key, Object.fromEntries(Object.keys(runs[0][key]).map((metric) =>
    [metric, mean(runs.map((r) => r[key][metric]))]))]));
}

function summarize(windows, profile) {
  const usable = windows.map((row) => row.profiles[profile]).filter(Boolean);
  return { windows: usable.length, policies: Object.fromEntries(POLICIES.map((key) => {
    const entries = usable.map((row) => row[key]);
    const deltas = entries.map((row) => row.wholePortfolioDeltaBps);
    return [key, {
      meanExtraOnlyDeltaPercent: round(mean(entries.map((row) => row.extraOnlyDeltaPercent))),
      meanWholePortfolioDeltaBps: round(mean(deltas)),
      bestWholePortfolioDeltaBps: deltas.length ? round(Math.max(...deltas)) : null,
      worstWholePortfolioDeltaBps: deltas.length ? round(Math.min(...deltas)) : null,
      betterWindows: deltas.filter((value) => value > EPSILON).length,
      meanReferenceExtraWeightPercent: round(mean(entries.map((row) => row.referenceExtraWeightPercent))),
      meanScreenSleeveEdgeAsPortfolioBps: round(mean(entries.map((row) => row.screenSleeveEdgeAsPortfolioBps))),
      meanCoreUninvestedPrincipalPercent: round(mean(entries.map((row) => row.coreUninvestedPrincipalPercent))),
      meanExtraUninvestedPrincipalPercent: round(mean(entries.map((row) => row.extraUninvestedPrincipalPercent))),
      meanCoreUninvestedAtFundingEndPercent: round(mean(entries.map((row) => row.coreUninvestedAtFundingEndPercent).filter(Number.isFinite))),
      meanExtraUninvestedAtFundingEndPercent: round(mean(entries.map((row) => row.extraUninvestedAtFundingEndPercent).filter(Number.isFinite)))
    }];
  })) };
}

function disjoint(windows) {
  let prior = "";
  return windows.filter((row) => {
    if (row.from <= prior) return false;
    prior = row.mark;
    return true;
  });
}

function historicalRobustness(windows, profile, originYear, years) {
  const usable = windows.filter((row) => row.profiles[profile]);
  function panel(rows) {
    const edges = rows.map(({ profiles }) => POLICIES.map((key) => profiles[profile][key].wholePortfolioDeltaBps));
    const bestByWindow = edges.map((values) => Math.max(...values));
    const summary = POLICIES.map((key, i) => {
      const all = edges.map((values) => values[i]);
      const regrets = all.map((value, j) => bestByWindow[j] - value);
      return [key, { meanEdgeBps: mean(all), averageRegretBps: round(mean(regrets)),
        worstRegretBps: regrets.length ? Math.max(...regrets) : null,
        aheadOfEarliest: all.filter((value) => value > EPSILON).length,
        behindEarliest: all.filter((value) => value < -EPSILON).length,
        tiedWithEarliest: all.filter((value) => Math.abs(value) <= EPSILON).length }];
    });
    const minWorst = rows.length ? Math.min(...summary.map(([, entry]) => entry.worstRegretBps)) : null;
    return {
      windows: rows.length, starts: rows.map(({ from }) => from),
      minWorstRegretRules: minWorst === null ? [] :
        summary.filter(([, entry]) => entry.worstRegretBps - minWorst <= EPSILON).map(([key]) => key),
      policies: Object.fromEntries(summary)
    };
  }
  // Each origin gets its own chronological, non-overlapping schedule including its settlement tail.
  const origins = Array.from({ length: years + 1 }, (_, offset) => {
    const from = startYear(originYear + offset);
    const rows = disjoint(usable.filter((row) => row.from >= from));
    return { from, ...panel(rows) };
  });
  const distinct = [...new Map(origins.filter(({ windows }) => windows)
    .map((entry) => [entry.starts.join(","), entry])).values()];
  return { rolling: panel(usable), eligibleOrigins: origins.filter(({ windows }) => windows).length,
    distinctOriginSchedules: distinct.length, origins,
    originSensitivity: Object.fromEntries(POLICIES.map((key) => {
      const means = distinct.map(({ policies }) => policies[key].meanEdgeBps);
      return [key, { meanEdgeRangeBps: means.length ? [round(Math.min(...means)), round(Math.max(...means))] : null,
        originsWithPositiveMean: means.filter((value) => value > EPSILON).length,
        originsWithNegativeMean: means.filter((value) => value < -EPSILON).length }];
    })) };
}

function buildTopUpPortfolioImpact(options) {
  const { open, observedPrices, rule } = prepareExtraAllocation(options);
  const sharedQuota = options.sharedQuota === true;
  const { annualMonthSweep = false } = options;
  if (typeof annualMonthSweep !== "boolean") throw new Error("annualMonthSweep must be boolean");
  if (rule.capMode !== "unlimited" && !sharedQuota) {
    throw new Error("Portfolio-impact study requires uncapped purchases unless sharedQuota is explicitly enabled");
  }
  if (sharedQuota && (rule.capMode === "unlimited" || Object.keys(options.dealing?.ordinaryCentsByDate ?? {}).length)) {
    throw new Error("Shared quota requires a finite schedule with no pre-subtracted ordinary contribution");
  }
  const { fromYear, through, waitSessions } = rule;
  const scenarios = Object.keys(FUNDING).flatMap((mode) => [10, 25, 50].flatMap((extraPercent) =>
    [0, 24].map((startingMonths) => ({ mode, extraPercent, startingMonths, key: `${mode}-${extraPercent}-${startingMonths}` }))));
  if (rule.budgetCents / 10 < rule.minOrderCents) throw new Error("Synthetic core DCA must leave enough for the smallest extra case");
  const horizons = HORIZONS.map((years) => {
    const windows = [];
    const skipped = [];
    for (let year = fromYear; startYear(year + years) <= through; year++) {
      const from = startYear(year), cutoffDate = startYear(year + years);
      const first = open.findIndex((row) => row.date >= from);
      const cutoff = open.findIndex((row) => row.date >= cutoffDate);
      if (first < 0 || cutoff < 0 || !open[cutoff - 1 + waitSessions]) continue;
      const days = open.slice(first, cutoff + waitSessions).map((day) => day.date < cutoffDate ? day : { ...day, deposit: false });
      const capacity = sharedQuota ? allocateCoreHeadroom(days, rule.budgetCents, rule.minOrderCents) : null;
      if (sharedQuota && !capacity) { skipped.push({ from, reason: "unknown_shared_quota" }); continue; }
      const core = outcomes(days, observedPrices, rule, rule.budgetCents, ["arrival"]).arrival;
      if (core.contributions !== years * 12 * rule.budgetCents) continue;
      if (capacity && (capacity.consumed !== core.investedCents || capacity.uninvested !== core.contributions - core.investedCents)) {
        throw new Error("The regular contribution order and reserved quota disagree");
      }
      const coreAtFundingEnd = sharedQuota ? outcomes(days.slice(0, cutoff - first), observedPrices, rule,
        rule.budgetCents, ["arrival"]).arrival : null;
      const profiles = Object.fromEntries(scenarios.map((scenario) => [scenario.key, combineWindow({ ...scenario,
        days: capacity?.remainingDays ?? days,
        nav: observedPrices, rule, year, years, core, coreAtFundingEnd })]));
      if (annualMonthSweep) for (const month of ANNUAL_MONTHS) {
        profiles[sweepKey(month)] = month === 1 ? profiles["annualJanuary-25-24"] : combineWindow({
          days: capacity?.remainingDays ?? days, nav: observedPrices, rule, year, years, core, coreAtFundingEnd,
          mode: "annualJanuary", annualMonth: month, extraPercent: 25, startingMonths: 24
        });
      }
      windows.push({ from, mark: days.at(-1).date, core: { contributedCents: core.contributions, investedCents: core.investedCents }, profiles });
    }
    const aligned = annualMonthSweep ? windows.filter((row) => ANNUAL_MONTHS.every((month) => row.profiles[sweepKey(month)])) : [];
    const annualMonthPanel = annualMonthSweep ? Object.fromEntries(ANNUAL_MONTHS.map((month) => {
      const key = sweepKey(month);
      return [month, {
        rolling: summarize(aligned, key), disjoint: summarize(disjoint(aligned), key),
        rollingAfterTestStart: summarize(aligned.filter(({ from }) => from >= startYear(rule.testYear)), key),
        robustness: historicalRobustness(aligned, key, fromYear, years)
      }];
    })) : undefined;
    return {
      years, windows, skipped,
      profiles: Object.fromEntries(scenarios.map(({ key }) => [key,
        { rolling: summarize(windows, key), disjoint: summarize(disjoint(windows), key),
          robustness: historicalRobustness(windows, key, fromYear, years) }])),
      ...(annualMonthPanel ? { annualMonthPanel, annualMonthExcludedWindows: windows.length - aligned.length } : {})
    };
  });
  return { version: "top-up-portfolio-impact-v2", rule: { ...rule, sharedQuota, screenSleeveEdgeBps: SCREEN_SLEEVE_EDGE_BPS }, scenarios, horizons };
}

module.exports = { buildTopUpPortfolioImpact, combine, allocateCoreHeadroom, historicalRobustness };
