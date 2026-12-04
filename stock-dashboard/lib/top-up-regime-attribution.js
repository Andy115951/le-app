const { prepareExtraAllocation, simulateExtraAllocation } = require("./extra-allocation-study");

const REGIMES = ["under10", "from10To20", "atLeast20"];
const STRATEGIES = ["calendarReserve", "review15And20", "review10To20", "monthly10"];
const startYear = (year) => `${year}-01-01`;
const mean = (values) => values.length ? Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(4)) : null;
const bucket = (depth) => depth + 1e-9 >= 20 ? "atLeast20" : depth + 1e-9 >= 10 ? "from10To20" : "under10";

function labelPriorYear(open, market) {
  const prices = market.map(({ adjustedClose }) => adjustedClose);
  const maxima = [];
  let index = -1;
  return open.map((day) => {
    while (market[index + 1]?.date < day.date) {
      ++index;
      if (maxima[0] <= index - 252) maxima.shift();
      while (maxima.length && prices[maxima.at(-1)] <= prices[index]) maxima.pop();
      maxima.push(index);
    }
    return { ...day, attributionDrawdown: index < 251 ? null : (1 - prices[index] / prices[maxima[0]]) * 100 };
  });
}

function attributeLots(dealing, lags, markNav, reserve, lot, maxLag) {
  const arrivals = dealing.flatMap((day, i) => day.deposit ? [i] : []);
  if (lags.length !== arrivals.length) throw new Error("Release and funding records do not match");
  const grouped = Object.fromEntries(REGIMES.map((key) => [key, { lots: 0, positiveLots: 0, totalLag: 0,
    referenceCents: 0, deltaCents: 0 }]));
  for (const [j, index] of arrivals.entries()) {
    const lag = lags[j], day = dealing[index];
    if (!Number.isFinite(day.attributionDrawdown) || !Number.isInteger(lag) || lag < 0 || lag > maxLag || !dealing[index + lag]) {
      throw new Error("Each extra contribution needs a known prior drawdown and a settled release");
    }
    const group = grouped[bucket(day.attributionDrawdown)];
    const delta = reserve * (1 / dealing[index + lag].nav - 1 / day.nav) * markNav;
    group.lots++;
    group.positiveLots += delta > 1e-8 ? 1 : 0;
    group.totalLag += lag;
    group.referenceCents += lot / day.nav * markNav;
    group.deltaCents += delta;
  }
  return grouped;
}

function summarize(windows) {
  return { windows: windows.length, strategies: Object.fromEntries(STRATEGIES.map((strategy) => {
    const rows = windows.map((row) => row.strategies[strategy]);
    return [strategy, {
      meanPortfolioDeltaBps: mean(rows.map((row) => row.portfolioDeltaBps)),
      higherWindows: rows.filter((row) => row.portfolioDeltaBps > 1e-8).length,
      regimes: Object.fromEntries(REGIMES.map((key) => {
        const entries = rows.map((row) => row.regimes[key]);
        const lots = entries.reduce((sum, row) => sum + row.lots, 0);
        return [key, {
          lotOccurrences: lots,
          windowsWithLots: entries.filter((row) => row.lots).length,
          positiveLotOccurrences: entries.reduce((sum, row) => sum + row.positiveLots, 0),
          meanWaitSessionsPerLot: lots ? entries.reduce((sum, row) => sum + row.totalLag, 0) / lots : null,
          meanPortfolioContributionBps: mean(entries.map((row) => row.portfolioDeltaBps)),
          meanBucketDeltaPercentWhenPresent: mean(entries.filter((row) => row.lots).map((row) =>
            row.deltaCents / row.referenceCents * 100))
        }];
      }))
    }];
  })) };
}

function disjoint(windows) {
  let mark = "";
  return windows.filter((row) => {
    if (row.from <= mark) return false;
    mark = row.mark;
    return true;
  });
}

function buildTopUpRegimeAttribution(options) {
  const { open: modeled, observedPrices, rule } = prepareExtraAllocation(options);
  const { extraPercent = 25, initialMonths = 24, regimeReference = "episodePeak" } = options;
  if (rule.capMode !== "unlimited" || Object.keys(options.dealing?.ordinaryCentsByDate ?? {}).length ||
      rule.cashAnnualYieldPercent !== 0 || rule.purchaseFeeBps !== 0) {
    throw new Error("Exact contribution attribution requires unlimited quota, no fees and no cash yield");
  }
  if (!["episodePeak", "prior252"].includes(regimeReference) ||
      !Number.isInteger(extraPercent) || extraPercent < 1 || extraPercent > 100 ||
      !Number.isInteger(initialMonths) || initialMonths < 0 || initialMonths > 120) {
    throw new Error("Invalid regime reference, synthetic extra amount or starting holdings");
  }
  const open = regimeReference === "prior252" ? labelPriorYear(modeled, options.market) : modeled.map((day) =>
    ({ ...day, attributionDrawdown: day.latestDrawdown }));
  const lot = Math.floor(rule.budgetCents * extraPercent / 100);
  const reserve = Math.floor(lot * rule.reservePercent / 100);
  if (Math.min(reserve, lot - reserve) < rule.minOrderCents) throw new Error("Both tranches must meet the order minimum");
  const horizons = [5, 10].map((years) => {
    const windows = [];
    for (let year = rule.fromYear; startYear(year + years) <= rule.through; year++) {
      const from = startYear(year), until = startYear(year + years);
      const first = open.findIndex(({ date }) => date >= from);
      const end = open.findIndex(({ date }) => date >= until);
      if (first < 0 || end <= first || !open[end - 1 + rule.waitSessions]) continue;
      const days = open.slice(first, end + rule.waitSessions).map((day) => day.date < until ? day : { ...day, deposit: false });
      if (days.filter((day) => day.deposit).length !== years * 12) continue;
      const nav = { rows: observedPrices, endIndex: days.at(-1).navIndex };
      // Only the attribution labels change; the signals must still see their original drawdown.
      const priced = days.map((day) => ({ ...day, nav: observedPrices[day.navIndex].nav }));
      const markNav = priced.at(-1).nav;
      const simulate = (key, amount) => simulateExtraAllocation(key, days, nav,
        { ...rule, budgetCents: amount, trackSchedule: key !== "arrival" });
      const core = simulate("arrival", rule.budgetCents).endingValueCents;
      const arrival = simulate("arrival", lot).endingValueCents;
      const held = initialMonths * rule.budgetCents * markNav / priced[0].nav;
      const bps = (amount) => amount / (core + held + arrival) * 10000;
      const strategies = Object.fromEntries(STRATEGIES.map((key) => {
        const r = simulate(key, lot);
        const regimes = attributeLots(priced, r.releaseLags, markNav, reserve, lot, rule.waitSessions);
        const attribution = Object.values(regimes).reduce((sum, group) => sum + group.deltaCents, 0);
        if (r.investedCents !== r.contributions || Math.abs(r.endingValueCents - arrival - attribution) > arrival * 1e-8) {
          throw new Error("Per-lot attribution must reconcile to the uncapped policy backtest");
        }
        for (const group of Object.values(regimes)) group.portfolioDeltaBps = bps(group.deltaCents);
        return [key, { portfolioDeltaBps: bps(attribution), regimes }];
      }));
      windows.push({ from, until, mark: days.at(-1).date, strategies });
    }
    return { years, rolling: summarize(windows), disjoint: summarize(disjoint(windows)), windows };
  });
  return { version: "top-up-regime-attribution-v1", researchOnly: true,
    rule: { ...rule, extraPercent, initialMonths, regimeReference }, horizons };
}

module.exports = { buildTopUpRegimeAttribution, attributeLots, labelPriorYear };
