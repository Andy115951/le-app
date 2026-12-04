const { prepareExtraAllocation, simulateExtraAllocation } = require("./extra-allocation-study");
const { allocateCoreHeadroom } = require("./top-up-portfolio-impact");

const HORIZONS = [5, 10];
const VARIANTS = ["beforeUncapped", "arrivalUncapped", "beforeShared", "arrivalShared", "reviewShared"];
const startYear = (year) => `${year}-01-01`;
const localTime = (value) => typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const mean = (values) => values.length ? Number((values.reduce((sum, v) => sum + v, 0) / values.length).toFixed(4)) : null;

function shiftEligibleDates(days, cutoffLocal, arrivalLocal, monthOverrides) {
  const eligible = new Set();
  let delayedDeposits = 0, calendarDaysDelayed = 0;
  for (const [i, day] of days.entries()) {
    if (!day.deposit) continue;
    const time = monthOverrides[day.date.slice(0, 7)] ?? arrivalLocal;
    const next = time < cutoffLocal ? day : days[i + 1];
    if (!next || eligible.has(next.date)) throw new Error("A funded month has no unique eligible session");
    eligible.add(next.date);
    if (next !== day) {
      delayedDeposits++;
      calendarDaysDelayed += (Date.parse(next.date) - Date.parse(day.date)) / 86_400_000;
    }
  }
  return { plan: days.map((day) => ({ ...day, deposit: eligible.has(day.date) })), delayedDeposits, calendarDaysDelayed };
}

function summarize(windows) {
  return {
    windows: windows.length,
    meanDelayedDepositPercent: mean(windows.map((row) => row.delayedDepositPercent)),
    meanCalendarDaysPerDelayedDeposit: mean(windows.map((row) => row.calendarDaysPerDelayedDeposit).filter(Number.isFinite)),
    contrastsBps: Object.fromEntries([
      ["missedCutoffWithoutCap", "arrivalUncapped", "beforeUncapped"],
      ["quotaBeforeCutoff", "beforeShared", "beforeUncapped"],
      ["missedCutoffWithQuota", "arrivalShared", "beforeShared"],
      ["quotaWithConfiguredArrival", "arrivalShared", "arrivalUncapped"],
      ["allExecutionFriction", "arrivalShared", "beforeUncapped"],
      ["waitingForReviewAfterFriction", "reviewShared", "arrivalShared"]
    ].map(([key, a, b]) => {
      const deltas = windows.map(({ strategies }) => strategies[a].portfolioDeltaBps - strategies[b].portfolioDeltaBps);
      return [key, { mean: mean(deltas), higherWindows: deltas.filter((v) => v > 1e-8).length }];
    })),
    strategies: Object.fromEntries(VARIANTS.map((key) => [key, {
      meanPortfolioDeltaBps: mean(windows.map((row) => row.strategies[key].portfolioDeltaBps)),
      meanPendingAtFundingEndPercent: mean(windows.map((row) => row.strategies[key].pendingAtFundingEndPercent)),
      meanPendingAtMarkPercent: mean(windows.map((row) => row.strategies[key].pendingAtMarkPercent))
    }]))
  };
}

function disjoint(windows) {
  let end = "";
  return windows.filter(({ from, mark }) => {
    if (from <= end) return false;
    end = mark;
    return true;
  });
}

function buildQdiiEntryFrictionStudy(options) {
  const { cutoffLocal, arrivalLocal, monthOverrides = {}, extraPercent = 25, initialMonths = 24 } = options;
  if (!localTime(cutoffLocal) || !localTime(arrivalLocal) || !monthOverrides ||
      typeof monthOverrides !== "object" || Array.isArray(monthOverrides) ||
      Object.entries(monthOverrides).some(([month, time]) => !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month) || !localTime(time)) ||
      !Number.isInteger(extraPercent) || extraPercent < 1 || extraPercent > 100 ||
      !Number.isInteger(initialMonths) || initialMonths < 0 || initialMonths > 120) {
    throw new Error("Provide Shanghai cutoffLocal and arrivalLocal, with optional YYYY-MM overrides and valid synthetic funding");
  }
  const { open, observedPrices, rule } = prepareExtraAllocation(options);
  if (rule.capMode === "unlimited" || Object.keys(options.dealing?.ordinaryCentsByDate ?? {}).length ||
      rule.cashAnnualYieldPercent !== 0) {
    throw new Error("Provide a shared finite quota without pre-subtracted DCA or cash yield");
  }
  const lot = Math.floor(rule.budgetCents * extraPercent / 100);
  if (lot < rule.minOrderCents) throw new Error("Extra funding is below the order minimum");
  const tail = Math.max(rule.waitSessions + 1, 63);
  const run = (policy, plan, last, budgetCents) => simulateExtraAllocation(policy, plan,
    { rows: observedPrices, endIndex: last.navIndex }, { ...rule, budgetCents });
  const horizons = HORIZONS.map((years) => {
    const windows = [], skipped = [];
    for (let year = rule.fromYear; startYear(year + years) <= rule.through; year++) {
      const from = startYear(year), fundingUntil = startYear(year + years);
      const first = open.findIndex((day) => day.date >= from);
      const end = open.findIndex((day) => day.date >= fundingUntil);
      if (first < 0 || end <= first || !open[end - 1 + tail]) continue;
      const days = open.slice(first, end + tail).map((day) =>
        day.date < fundingUntil ? day : { ...day, deposit: false });
      const deposits = years * 12;
      if (days.filter((day) => day.deposit).length !== deposits) continue;
      const remaining = allocateCoreHeadroom(days, rule.budgetCents, rule.minOrderCents);
      if (!remaining) { skipped.push({ from, reason: "unknown_shared_quota" }); continue; }
      const last = days.at(-1), fundingEnd = days[end - first - 1];
      const core = run("arrival", days, last, rule.budgetCents);
      if (core.status !== "scored" || core.investedCents !== remaining.consumed) {
        throw new Error("The regular holdings and quota queue disagree");
      }
      const shifted = shiftEligibleDates(remaining.remainingDays, cutoffLocal, arrivalLocal, monthOverrides);
      const uncapped = (plan) => plan.map((day) => ({ ...day, headroom: Infinity }));
      const scenarios = {
        beforeUncapped: ["arrival", uncapped(remaining.remainingDays)],
        arrivalUncapped: ["arrival", uncapped(shifted.plan)],
        beforeShared: ["arrival", remaining.remainingDays],
        arrivalShared: ["arrival", shifted.plan],
        reviewShared: ["review15And20", shifted.plan]
      };
      const principal = deposits * lot;
      const held = initialMonths * rule.budgetCents * observedPrices[last.navIndex].nav / observedPrices[days[0].navIndex].nav;
      const earliestRun = run("arrival", scenarios.beforeUncapped[1], last, lot);
      const earliest = earliestRun.endingValueCents;
      const baseline = held + core.endingValueCents + earliest;
      const pendingPercent = (filled) => (principal - filled) / principal * 100;
      const strategies = Object.fromEntries(Object.entries(scenarios).map(([key, [policy, plan]]) => {
        const result = key === "beforeUncapped" ? earliestRun : run(policy, plan, last, lot);
        const interim = run(policy, plan.slice(0, end - first), fundingEnd, lot);
        if (result.status !== "scored" || result.contributions !== principal) {
          throw new Error("Every strategy must receive identical funded principal");
        }
        return [key, {
          portfolioDeltaBps: (result.endingValueCents - earliest) / baseline * 10_000,
          pendingAtFundingEndPercent: pendingPercent(interim.investedCents),
          pendingAtMarkPercent: pendingPercent(result.investedCents)
        }];
      }));
      windows.push({ from, fundingUntil, mark: last.date, delayedDepositPercent: shifted.delayedDeposits / deposits * 100,
        calendarDaysPerDelayedDeposit: shifted.delayedDeposits ? shifted.calendarDaysDelayed / shifted.delayedDeposits : null,
        corePendingAtMarkCents: remaining.uninvested, strategies });
    }
    return { years, rolling: summarize(windows), disjoint: summarize(disjoint(windows)), skipped, windows };
  });
  return { version: "qdii-entry-friction-v1", modeledOnly: true, rule: { ...rule, cutoffLocal, arrivalLocal, monthOverrides,
    extraPercent, initialMonths, settlementSessions: tail, calendarMode: options.dealing.calendarMode }, horizons };
}

module.exports = { buildQdiiEntryFrictionStudy, shiftEligibleDates };
