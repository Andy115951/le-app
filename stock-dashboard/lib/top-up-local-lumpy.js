const { prepareExtraAllocation, simulateExtraAllocation } = require("./extra-allocation-study");
const { planFunding, planAnnualFundingMonth } = require("./top-up-funding-study");
const { allocateCoreHeadroom } = require("./top-up-portfolio-impact");
const { localDipPlan, priorCloses } = require("./top-up-local-dip");

const MODES = { monthly: 1, irregularQuarterly: 3, annualJanuary: 12 };
const PAYDAYS = [1, 7, 14, 21, 28];
const ANNUAL_MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);
const annualMode = (month) => "annual" + String(month).padStart(2, "0");
const SEEDS = Array.from({ length: 12 }, (_, i) => i + 1);
const POLICIES = ["fixedWait", "oldPeakReview", "localDip"];
const startYear = (year) => `${year}-01-01`;
const rawMean = (values) => values.reduce((sum, n) => sum + n, 0) / values.length;
const mean = (values) => values.length ? 0 + Number(rawMean(values).toFixed(4)) : null;

function planMonthlyPaydays(days, year, years, calendarDay, waitSessions) {
  const dates = new Set();
  let i = 0;
  let crossMonthDeposits = 0;
  for (let y = year; y < year + years; y++) {
    for (let month = 1; month <= 12; month++) {
      const monthKey = y + "-" + String(month).padStart(2, "0");
      const target = monthKey + "-" + String(calendarDay).padStart(2, "0");
      while (days[i]?.date < target) i++;
      const date = days[i]?.date;
      // Do not map two separately funded months to a single fixed-size deposit.
      if (!date || dates.has(date) || !days[i + waitSessions]) return null;
      if (!date.startsWith(monthKey)) crossMonthDeposits++;
      dates.add(date);
    }
  }
  return { dates, crossMonthDeposits };
}

function scoreFunding({ days, room, closes, nav, initialAndCore, rule, year, years, mode, payday, annualMonth, normalLot }) {
  const multiple = annualMonth !== undefined ? 12 : payday === undefined ? MODES[mode] : 1;
  const lot = normalLot * multiple;
  const fundingDays = days.filter((row) => row.date < startYear(year + years));
  const seeds = mode === "irregularQuarterly" ? SEEDS : [0];
  const runs = [];
  for (const seed of seeds) {
    const calendarPlan = payday === undefined ? null : planMonthlyPaydays(days, year, years, payday, rule.waitSessions);
    const deposits = annualMonth !== undefined ? planAnnualFundingMonth(fundingDays, year, years, annualMonth) :
      payday === undefined ? planFunding(fundingDays, year, years, mode, seed) : calendarPlan?.dates;
    if (!deposits) return null;
    const plan = room.map((row) => ({ ...row, deposit: deposits.has(row.date) }));
    const lags = localDipPlan(plan, closes);
    const run = (policy, delayPlan) => simulateExtraAllocation(policy, plan, nav, { ...rule, budgetCents: lot, delayPlan });
    const arrival = run("arrival");
    const principal = years * 12 * normalLot;
    if (deposits.size * lot !== principal || arrival.contributions !== principal) {
      throw new Error("Every cash flow schedule must fund the same total principal");
    }
    const denominator = initialAndCore + arrival.endingValueCents;
    const outcomes = { fixedWait: run("calendarReserve"), oldPeakReview: run("review15And20"),
      localDip: run("calendarReserve", lags) };
    const policies = Object.fromEntries(Object.entries(outcomes).map(([key, outcome]) => {
      if (outcome.status !== "scored" || outcome.contributions !== principal) throw new Error("Extra timing changed external funding");
      return [key, { terminalDeltaBps: (outcome.endingValueCents - arrival.endingValueCents) / denominator * 10000,
        pendingPercent: (principal - outcome.investedCents) / principal * 100 }];
    }));
    runs.push({ seed, earlyReleasePercent: lags.filter((lag) => lag < rule.waitSessions).length / lags.length * 100,
      ...(annualMonth === undefined ? {} : { fundingDates: [...deposits] }),
      ...(calendarPlan ? { crossMonthDeposits: calendarPlan.crossMonthDeposits } : {}), policies });
  }
  return { fundedLots: years * 12 / multiple, fundedCents: years * 12 * normalLot, runs,
    earlyReleasePercent: rawMean(runs.map((r) => r.earlyReleasePercent)),
    policies: Object.fromEntries(POLICIES.map((key) => [key, {
      terminalDeltaBps: rawMean(runs.map((run) => run.policies[key].terminalDeltaBps)),
      pendingPercent: rawMean(runs.map((run) => run.policies[key].pendingPercent))
    }])) };
}

function disjoint(rows) {
  let end = "";
  return rows.filter((row) => {
    if (row.from <= end) return false;
    end = row.mark;
    return true;
  });
}

function summarize(windows, mode) {
  const rows = windows.map((row) => row.funding[mode]);
  const local = rows.map((row) => row.policies.localDip.terminalDeltaBps);
  const seedMeans = rows.length && mode === "irregularQuarterly" ? SEEDS.map((_, i) =>
    rawMean(rows.map((row) => row.runs[i].policies.localDip.terminalDeltaBps))) : [];
  return {
    windows: rows.length, meanEarlyReleasePercent: mean(rows.map((row) => row.earlyReleasePercent)),
    meanLocalVersusFixedBps: mean(rows.map((row) => row.policies.localDip.terminalDeltaBps - row.policies.fixedWait.terminalDeltaBps)),
    minimumLocalSeedMeanBps: seedMeans.length ? mean([Math.min(...seedMeans)]) : null,
    maximumLocalSeedMeanBps: seedMeans.length ? mean([Math.max(...seedMeans)]) : null,
    localSeedsWithPositiveMean: seedMeans.length ? seedMeans.filter((d) => d > 1e-8).length : null,
    localWindowsWithPositiveMean: local.filter((d) => d > 1e-8).length,
    policies: Object.fromEntries(POLICIES.map((key) => [key, {
      meanTerminalDeltaBps: mean(rows.map((r) => r.policies[key].terminalDeltaBps)),
      meanPendingPercent: mean(rows.map((r) => r.policies[key].pendingPercent))
    }]))
  };
}

function annualPhaseRange(schedules, windowType) {
  const phases = ANNUAL_MONTHS.flatMap((month) => {
    const stats = schedules[annualMode(month)][windowType];
    const gross = stats.policies.localDip.meanTerminalDeltaBps;
    return gross === null ? [] : [{ gross, relativeToFixed: stats.meanLocalVersusFixedBps }];
  });
  const span = (values) => values.length ? [Math.min(...values), Math.max(...values)] : null;
  return {
    scoredMonths: phases.length,
    aboveEarliestMonths: phases.filter(({ gross }) => gross > 0).length,
    aboveBothMonths: phases.filter(({ gross, relativeToFixed }) => gross > 0 && relativeToFixed > 0).length,
    versusEarliestBpsRange: span(phases.map(({ gross }) => gross)),
    versusFixedBpsRange: span(phases.map(({ relativeToFixed }) => relativeToFixed))
  };
}

function buildTopUpLocalLumpy(options) {
  const { extraPercent = 25, initialMonths = 24, testCalendarPaydays = false, testAnnualFundingMonths = false } = options;
  if (typeof testCalendarPaydays !== "boolean") throw new Error("testCalendarPaydays must be boolean");
  if (typeof testAnnualFundingMonths !== "boolean") throw new Error("testAnnualFundingMonths must be boolean");
  if (!Number.isInteger(extraPercent) || extraPercent < 1 || extraPercent > 100 ||
      !Number.isInteger(initialMonths) || initialMonths < 0 || initialMonths > 120 ||
      options.waitSessions !== undefined || options.reservePercent !== undefined ||
      Object.keys(options.dealing?.ordinaryCentsByDate ?? {}).length || options.cashAnnualYieldPercent) {
    throw new Error("Use the fixed 22-session split, no cash yield or pre-subtracted DCA, and valid synthetic cash flows");
  }
  const { open, observedPrices, rule } = prepareExtraAllocation({ ...options, waitSessions: 22, reservePercent: 50 });
  if (testAnnualFundingMonths && rule.capMode !== "unlimited") {
    throw new Error("The annual arrival month sensitivity requires unrestricted funding");
  }
  const normalLot = Math.floor(rule.budgetCents * extraPercent / 100);
  if (Math.floor(normalLot / 2) < rule.minOrderCents) throw new Error("Each contribution half must meet the order minimum");
  const labeled = priorCloses(open, options.market);
  const profiles = Object.keys(MODES).map((mode) => ({ mode }));
  if (testCalendarPaydays) profiles.push(...PAYDAYS.map((payday) => ({ payday, mode: "day" + String(payday).padStart(2, "0") })));
  if (testAnnualFundingMonths) profiles.push(...ANNUAL_MONTHS.map((annualMonth) => ({ annualMonth, mode: annualMode(annualMonth) })));
  const horizons = [5, 10].map((years) => {
    const windows = [], skipped = [];
    for (let year = rule.fromYear; startYear(year + years) <= rule.through; year++) {
      const from = startYear(year), until = startYear(year + years);
      const first = open.findIndex(({ date }) => date >= from);
      const end = open.findIndex(({ date }) => date >= until);
      if (first < 0 || end <= first || !open[end - 1 + 63]) continue;
      const days = open.slice(first, end + 63).map((row) => row.date < until ? row : { ...row, deposit: false });
      if (days.filter((row) => row.deposit).length !== years * 12) continue;
      const capacity = allocateCoreHeadroom(days, rule.budgetCents, rule.minOrderCents);
      if (!capacity) { skipped.push({ from, reason: "unknown_shared_quota" }); continue; }
      const nav = { rows: observedPrices, endIndex: days.at(-1).navIndex };
      const core = simulateExtraAllocation("arrival", days, nav, rule);
      if (core.investedCents !== capacity.consumed) throw new Error("Protected regular contribution fills disagree");
      const initial = initialMonths * rule.budgetCents * observedPrices[nav.endIndex].nav / observedPrices[days[0].navIndex].nav;
      const closes = labeled.slice(first, end + 63);
      const funding = Object.fromEntries(profiles.map((profile) => [profile.mode, scoreFunding({ ...profile, days,
        room: capacity.remainingDays, closes, nav, initialAndCore: initial + core.endingValueCents, rule, year, years, normalLot })]));
      if (Object.values(funding).some((outcome) => !outcome)) { skipped.push({ from, reason: "missing_funded_session" }); continue; }
      windows.push({ from, mark: days.at(-1).date, coreFundedCents: core.contributions, coreInvestedCents: core.investedCents, funding });
    }
    const selected = disjoint(windows);
    const schedules = Object.fromEntries(profiles.map(({ mode }) => [mode,
      { rolling: summarize(windows, mode), disjoint: summarize(selected, mode) }]));
    return { years, windows, skipped, schedules, ...(testAnnualFundingMonths ? { annualPhaseSensitivity: {
      rolling: annualPhaseRange(schedules, "rolling"), disjoint: annualPhaseRange(schedules, "disjoint")
    } } : {}) };
  });
  return { version: "top-up-local-lumpy-v1", researchOnly: true,
    rule: { ...rule, extraPercent, initialMonths, discountPercent: 3, settlementSessions: 63, irregularSeeds: SEEDS,
      ...(testCalendarPaydays ? { testedCalendarPaydays: PAYDAYS } : {}),
      ...(testAnnualFundingMonths ? { testedAnnualFundingMonths: ANNUAL_MONTHS } : {}) }, horizons };
}

module.exports = { buildTopUpLocalLumpy, planMonthlyPaydays };
