const { isDate, validateDrawdownVxnInput } = require("./drawdown-vxn-study");
const { scanDrawdown } = require("./top-up-trend-study");
const { dealingSessions } = require("./qdii-top-up-study");

const POLICIES = ["arrival", "calendarReserve", "review15And20", "review10To20", "monthly10"];
const LIMIT_EPSILON = 1e-9;
const pct = (ratio) => (ratio - 1) * 100;
const cents = (v) => Number.isSafeInteger(v) && v >= 0;
const average = (values) => values.length ? Number((values.reduce((sum, v) => sum + v, 0) / values.length).toFixed(4)) : null;

function normalizeOpen(market, nav, dealing, peakMode) {
  const snapshots = scanDrawdown(market, peakMode);
  let marketIndex = -1;
  let month = "";
  return dealingSessions(market, nav, dealing).map((day, i) => {
    const hits = new Set();
    // During market closures, multiple US signals may become actionable on the same dealing date.
    while (market[marketIndex + 1]?.date < day.date) {
      for (const level of snapshots[++marketIndex]?.hits ?? []) hits.add(level);
    }
    const newMonth = day.date.slice(0, 7);
    const deposit = newMonth !== month;
    month = newMonth;
    return { ...day, i, deposit, monthOpen: deposit, hits, latestDrawdown: snapshots[marketIndex]?.depth ?? 0 };
  });
}

function shouldRelease(policy, day) {
  if (policy === "arrival" || policy === "calendarReserve") return false;
  if (day.hits.has(15) || day.hits.has(20)) return true;
  if (policy === "review10To20") return day.hits.has(10);
  return policy === "monthly10" && monthlyCheckpoint(day);
}

const monthlyCheckpoint = (day) => day.monthOpen && day.latestDrawdown + LIMIT_EPSILON >= 10;

function simulate(policy, days, nav, { budgetCents, reservePercent, waitSessions, minOrderCents, purchaseFeeBps,
  cashAnnualYieldPercent, delayPlan, trackSchedule = false }) {
  const roomPerDeposit = policy === "arrival" ? 0 : Math.floor(budgetCents * reservePercent / 100);
  const ledger = [];
  const startingNavIndex = days[0].navIndex;
  const contributions = days.filter(({ deposit }) => deposit).length * budgetCents;
  const releaseLags = [];
  let ready = 0, reserved = 0, units = 0, unitValue = 1, unitHigh = 1, worst = 0, wealth = 0;
  let nextDealing = 0;
  let buyDays = 0, depositDays = 0, reviewDays = 0, releasedAtReviews = 0, releasedAtDeadline = 0, filled = 0, cashExposure = 0;
  function mark(value, externalFlow) {
    const prior = wealth + externalFlow;
    if (prior > 0) unitValue *= value / prior;
    wealth = value;
    unitHigh = Math.max(unitHigh, unitValue);
    worst = Math.min(worst, pct(unitValue / unitHigh));
  }
  function releaseAtDeadline(i) {
    while (ledger[0]?.due <= i) {
      const { amount, order, started } = ledger.shift();
      if (trackSchedule) releaseLags[order] = i - started;
      reserved -= amount;
      ready += amount;
      releasedAtDeadline += amount;
    }
  }

  // Interest stays in a separate cash sleeve: no policy can use it to enlarge that day's order.
  let interest = 0;
  for (let index = startingNavIndex; index <= nav.endIndex; index++) {
    const row = nav.rows[index];
    if (index > startingNavIndex && cashAnnualYieldPercent) {
      const elapsed = (Date.parse(row.date) - Date.parse(nav.rows[index - 1].date)) / 86_400_000;
      interest += (ready + reserved + interest) * ((1 + cashAnnualYieldPercent / 100) ** (elapsed / 365) - 1);
    }
    const before = units * row.nav + ready + reserved + interest;
    mark(before, 0);
    const day = days[nextDealing];
    if (day?.navIndex !== index) continue;
    nextDealing++;
    releaseAtDeadline(day.i);
    const signal = shouldRelease(policy, day);
    let releasedToday = 0;
    if (signal && reserved > 0) {
      releasedToday = reserved;
      ready += reserved;
      reserved = 0;
      if (trackSchedule) for (const { order, started } of ledger) releaseLags[order] = day.i - started;
      ledger.length = 0;
    }
    const deposit = day.deposit ? budgetCents : 0;
    if (deposit) {
      const order = depositDays;
      depositDays++;
      if (trackSchedule) releaseLags.push(null);
      if (policy === "monthly10" && monthlyCheckpoint(day)) {
        releasedToday += roomPerDeposit;
        ready += deposit;
        if (trackSchedule) releaseLags[order] = 0;
      } else {
        const delay = delayPlan?.[order] ?? waitSessions;
        if (!roomPerDeposit || delay === 0) {
          ready += deposit;
          if (trackSchedule) releaseLags[order] = 0;
        } else {
          ready += deposit - roomPerDeposit;
          reserved += roomPerDeposit;
          const entry = { due: day.i + delay, amount: roomPerDeposit, order, started: day.i };
          const insertion = delayPlan ? ledger.findIndex((e) => e.due > entry.due) : -1;
          if (insertion < 0) ledger.push(entry);
          else ledger.splice(insertion, 0, entry);
        }
      }
    }
    if (releasedToday) {
      reviewDays++;
      releasedAtReviews += releasedToday;
    }
    if (ready >= minOrderCents && day.headroom === null) return { status: "unknown_quota", date: row.date };
    const amount = Math.min(ready, day.headroom ?? 0);
    if (amount >= minOrderCents) {
      buyDays++;
      filled += amount;
      ready -= amount;
      units += amount / (1 + purchaseFeeBps / 10_000) / row.nav;
    }
    if (trackSchedule) cashExposure += ready + reserved;
    mark(units * row.nav + ready + reserved + interest, deposit);
  }
  return { status: "scored", contributions, depositDays, buyDays, reviewDays, releasedAtReviews, releasedAtDeadline,
    investedCents: filled, endingCashCents: ready + reserved + interest, endingReserveCents: reserved, endingValueCents: wealth,
    gainOverContributionsPercent: pct(wealth / contributions), maxDrawdownPercent: worst,
    ...(trackSchedule ? { releaseLags, cashDealingDaysPerFundedUnit: cashExposure / contributions } : {}) };
}

function summarize(cohorts) {
  const rows = cohorts.filter((c) => c.status === "scored");
  return {
    cohorts: rows.length, excludedCohorts: cohorts.length - rows.length,
    policies: Object.fromEntries(POLICIES.map((key) => {
      const delta = (row, ref) => pct(row.policies[key].endingValueCents / row.policies[ref].endingValueCents);
      const versusArrival = rows.map((row) => delta(row, "arrival"));
      return [key, {
        endValueDeltaVsArrivalPercent: average(versusArrival),
        endValueDeltaVsCalendarReservePercent: average(rows.map((row) => delta(row, "calendarReserve"))),
        worstEndValueDeltaVsArrivalPercent: versusArrival.length ? Math.min(...versusArrival) : null,
        higherEndValueThanArrival: versusArrival.filter((value) => value > LIMIT_EPSILON).length,
        higherEndValueThanCalendarReserve: rows.filter((row) => delta(row, "calendarReserve") > LIMIT_EPSILON).length,
        maxDrawdownDeltaVsArrivalPoints: average(rows.map(({ policies }) =>
          policies[key].maxDrawdownPercent - policies.arrival.maxDrawdownPercent)),
        meanReviewDays: average(rows.map(({ policies }) => policies[key].reviewDays)),
        meanBuyDays: average(rows.map(({ policies }) => policies[key].buyDays)),
        meanUninvestedPrincipalPercent: average(rows.map(({ policies }) =>
          (1 - policies[key].investedCents / policies[key].contributions) * 100))
      }];
    }))
  };
}

function disjoint(cohorts) {
  let nextStart = "";
  return cohorts.filter((row) => {
    if (row.from < nextStart) return false;
    nextStart = row.until;
    return true;
  });
}

function prepareExtraAllocation(options) {
  const { market, nav, fromYear, testYear, confirmationYear, through, windowMonths = 36, peakMode = "history",
    dealing = { calendarMode: "jointNavProxy", capMode: "unlimited" }, budgetCents = 100_000, reservePercent = 50,
    waitSessions = 63, minOrderCents = 100, purchaseFeeBps = 0, cashAnnualYieldPercent = 0 } = options;
  const years = [fromYear, testYear, confirmationYear];
  if (!isDate(through) || !years.every((year, i) => Number.isInteger(year) && year >= 1901 && year < Number(through.slice(0, 4)) &&
      (!i || year > years[i - 1])) || ![36, 60].includes(windowMonths) ||
      !["history", "rolling252"].includes(peakMode) || !cents(budgetCents) || budgetCents < minOrderCents || budgetCents > 100_000_000 ||
      !cents(minOrderCents) || !minOrderCents || !cents(reservePercent) || reservePercent > 100 ||
      !Number.isInteger(waitSessions) || waitSessions < 1 || waitSessions > 126 ||
      !Number.isFinite(purchaseFeeBps) || purchaseFeeBps < 0 || purchaseFeeBps > 500 ||
      !Number.isFinite(cashAnnualYieldPercent) || cashAnnualYieldPercent < 0 || cashAnnualYieldPercent > 25) {
    throw new Error("Invalid cohort dates, budget, reserve, quota, fee or yield");
  }
  const startYear = (year) => year + "-01-01";
  const from = startYear(fromYear);
  validateDrawdownVxnInput({ sessions: market, evaluationStart: from, evaluationEnd: through, drawdownPercent: 10 });
  if (market.findIndex((row) => row.date >= from) < 252 || market.at(-1).date < through || !Array.isArray(nav) ||
      !nav.length || nav[0]?.date > from || nav.at(-1)?.date < through || nav.some((row, i) => !isDate(row?.date) ||
        !Number.isFinite(row.nav) || row.nav <= 0 || (i && nav[i - 1].date >= row.date))) {
    throw new Error("Need market warmup and complete positive NAV coverage through the final date");
  }
  const observedPrices = nav.filter((r) => r.date <= through);
  const open = normalizeOpen(market.filter((r) => r.date <= through), observedPrices, dealing, peakMode);
  return { open, observedPrices, rule: { fromYear, testYear, confirmationYear, through, windowMonths, peakMode, budgetCents,
    reservePercent, waitSessions, minOrderCents, purchaseFeeBps, cashAnnualYieldPercent, capMode: dealing.capMode } };
}

function buildExtraAllocationStudy(options) {
  const { open, observedPrices, rule } = prepareExtraAllocation(options);
  const { fromYear, testYear, confirmationYear, through, windowMonths } = rule;
  const startYear = (year) => year + "-01-01";
  const from = startYear(fromYear);
  const cohorts = [];
  for (let year = fromYear; startYear(year + windowMonths / 12) <= through; year++) {
    const start = startYear(year), until = startYear(year + windowMonths / 12);
    const days = open.filter((row) => start <= row.date && row.date < until);
    if (days.filter((row) => row.deposit).length !== windowMonths) {
      cohorts.push({ from: start, until, status: "missing_dealing_month" });
      continue;
    }
    const endIndex = observedPrices.findLastIndex((row) => row.date < until);
    const policies = Object.fromEntries(POLICIES.map((key) => [key, simulate(key, days, { rows: observedPrices, endIndex }, rule)]));
    cohorts.push({ from: start, until, status: POLICIES.every((key) => policies[key].status === "scored") ? "scored" : "unknown_quota",
      markDate: observedPrices[endIndex].date, policies });
  }
  const phases = { development: [from, startYear(testYear)], test: [startYear(testYear), startYear(confirmationYear)],
    confirmation: [startYear(confirmationYear), null] };
  return {
    version: "extra-allocation-v1", rule,
    rolling: summarize(cohorts), disjoint: summarize(disjoint(cohorts)), cohorts,
    periods: Object.fromEntries(Object.entries(phases).map(([key, [start, end]]) => {
      const inPhase = cohorts.filter((row) => row.from >= start && (!end || row.until <= end));
      return [key, { rolling: summarize(inPhase), disjoint: summarize(disjoint(inPhase)) }];
    }))
  };
}

module.exports = { buildExtraAllocationStudy, prepareExtraAllocation, normalizeOpen, simulateExtraAllocation: simulate };
