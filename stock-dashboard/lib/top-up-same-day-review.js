const { prepareExtraAllocation, simulateExtraAllocation } = require("./extra-allocation-study");
const { allocateCoreHeadroom, combine } = require("./top-up-portfolio-impact");
const { fundingDates } = require("./top-up-short-wait");

const POLICIES = { review15And20: [15, 20], review10To20: [10, 15, 20] };
const PAYDAYS = [1, 7, 14, 21, 28];
const EPS = 1e-8;
const mean = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

function sameDayLags(days, lags, levels) {
  const funded = days.filter(({ deposit }) => deposit);
  if (funded.length !== lags.length || lags.some((lag) => !Number.isInteger(lag) || lag < 0)) {
    throw new Error("Same-day comparison needs one settled lag per funded lot");
  }
  return funded.map(({ hits }, i) => levels.some((level) => hits.has(level)) ? 0 : lags[i]);
}

function evaluate(plan, nav, settings, portfolio) {
  const funded = plan.filter(({ deposit }) => deposit);
  const run = (policy, delayPlan) => simulateExtraAllocation(policy, plan, nav,
    { ...settings, trackSchedule: Boolean(POLICIES[policy]), delayPlan });
  const earliest = run("arrival");
  const compare = Object.fromEntries(Object.entries(POLICIES).map(([policy, levels]) => {
    const original = run(policy);
    const adjustedLags = sameDayLags(plan, original.releaseLags, levels);
    const replay = run("calendarReserve", original.releaseLags);
    if (replay.investedCents !== original.investedCents ||
        Math.abs(replay.endingValueCents - original.endingValueCents) > EPS * earliest.contributions) {
      throw new Error("Original release schedule must reproduce the frozen historical comparator");
    }
    const adjusted = run("calendarReserve", adjustedLags);
    const matched = [earliest, original, adjusted].every((row) =>
      row.contributions === earliest.contributions && row.investedCents === row.contributions);
    const changedDates = funded.filter((_, i) => adjustedLags[i] !== original.releaseLags[i]).map(({ date }) => date);
    const delta = (result) => combine(portfolio.ordinary, portfolio.held,
      earliest.endingValueCents, result.endingValueCents).wholePortfolioDeltaBps;
    return [policy, { changedDates, matched, originalBps: matched ? delta(original) : null,
      adjustedBps: matched ? delta(adjusted) : null }];
  }));
  return compare;
}

function disjoint(windows) {
  let mark = "";
  return windows.filter((row) => {
    if (row.from <= mark) return false;
    mark = row.mark;
    return true;
  });
}

function summarize(windows) {
  return { windows: windows.length, policies: Object.fromEntries(Object.keys(POLICIES).map((key) => {
    const rows = windows.map(({ review }) => review[key]).filter(({ matched }) => matched);
    return [key, { paired: rows.length, changedWindows: rows.filter(({ changedDates }) => changedDates.length > 0).length,
      uniqueChangedFundingDates: new Set(rows.flatMap(({ changedDates }) => changedDates)).size,
      totalChangedLotOccurrences: rows.reduce((sum, { changedDates }) => sum + changedDates.length, 0),
      originalMeanVsEarliestBps: mean(rows.map(({ originalBps }) => originalBps)),
      adjustedMeanVsEarliestBps: mean(rows.map(({ adjustedBps }) => adjustedBps)),
      meanChangeBps: mean(rows.map(({ originalBps, adjustedBps }) => adjustedBps - originalBps)) }];
  })) };
}

function buildSameDayReviewStudy(options) {
  const { open, observedPrices, rule } = prepareExtraAllocation(options);
  if (rule.reservePercent !== 50 || rule.waitSessions !== 22 || rule.cashAnnualYieldPercent ||
      Object.keys(options.dealing?.ordinaryCentsByDate ?? {}).length) {
    throw new Error("Use the 50/50 22-session model, no cash yield or pre-subtracted DCA");
  }
  const horizons = [5, 10].map((years) => {
    const panels = Object.fromEntries(PAYDAYS.map((day) => [day, []]));
    let unknownQuotaWindows = 0, incompleteFundingWindows = 0;
    for (let year = rule.fromYear; `${year + years}-01-01` <= rule.through; year++) {
      const from = `${year}-01-01`, until = `${year + years}-01-01`;
      const start = open.findIndex(({ date }) => date >= from), cutoff = open.findIndex(({ date }) => date >= until);
      if (start < 0 || cutoff <= start || !open[cutoff - 1 + 63]) continue;
      const days = open.slice(start, cutoff + 63).map((day, index) => ({ ...day, index, deposit: day.deposit && day.date < until }));
      const funded = days.filter(({ date }) => date < until);
      if (funded.filter(({ deposit }) => deposit).length !== years * 12) continue;
      const room = allocateCoreHeadroom(days, rule.budgetCents, rule.minOrderCents);
      if (!room) { unknownQuotaWindows++; continue; }
      const datesFor = Object.fromEntries(PAYDAYS.map((day) => [day, fundingDates(funded, day)]));
      if (PAYDAYS.some((day) => datesFor[day].length !== years * 12)) { incompleteFundingWindows++; continue; }
      const mark = days.at(-1).date;
      const nav = { rows: observedPrices, endIndex: days.at(-1).navIndex };
      const core = simulateExtraAllocation("arrival", days, nav, rule);
      if (core.investedCents !== room.consumed || core.contributions !== room.consumed + room.uninvested) {
        throw new Error("DCA protection differs from the modeled priority queue");
      }
      const held = 24 * rule.budgetCents * observedPrices[nav.endIndex].nav / observedPrices[days[0].navIndex].nav;
      for (const day of PAYDAYS) {
        const dates = new Set(datesFor[day].map(({ date }) => date));
        const plan = room.remainingDays.map((r) => ({ ...r, deposit: dates.has(r.date) }));
        panels[day].push({ from, mark, review: evaluate(plan, nav, { ...rule, budgetCents: Math.floor(rule.budgetCents / 4) },
          { ordinary: core.endingValueCents, held }) });
      }
    }
    return { years, unknownQuotaWindows, incompleteFundingWindows, paydays: Object.fromEntries(PAYDAYS.map((day) =>
      [day, { rolling: summarize(panels[day]), disjoint: summarize(disjoint(panels[day])) }])) };
  });
  return { version: "top-up-same-day-review-v1", scope: "retrospective_already_funded_before_cutoff",
    fromYear: rule.fromYear, through: rule.through, horizons };
}

module.exports = { buildSameDayReviewStudy, sameDayLags };
