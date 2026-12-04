const { prepareExtraAllocation, simulateExtraAllocation } = require("./extra-allocation-study");
const { combine } = require("./top-up-portfolio-impact");
const { labelPriorYear } = require("./top-up-regime-attribution");
const { summarizeOneDayValue } = require("./top-up-one-day-value");

const WINDOWS = [1, 5, 22, 63];
const HORIZONS = [5, 10];
const SIGNALS = ["calendarReserve", "review15And20", "review10To20", "monthly10"];
const DRAWDOWN_THRESHOLDS = [10, 15, 20];
const startYear = (year) => `${year}-01-01`;
const average = (values) => values.length ? Number((values.reduce((sum, n) => sum + n, 0) / values.length).toFixed(4)) : null;
const rounded = (value) => Number(value.toFixed(4));

function opportunityProfile(gains) {
  const total = gains.reduce((sum, { units }) => sum + units, 0);
  const share = (units) => total > 0 ? units / total * 100 : null;
  const byYear = new Map();
  for (const { date, units, depth } of gains) {
    if (!Number.isFinite(depth)) throw new Error("Every funded lot needs 252 earlier NDX closes");
    const year = date.slice(0, 4);
    byYear.set(year, (byYear.get(year) ?? 0) + units);
  }
  const top = gains.map(({ units }) => units).sort((a, b) => b - a).slice(0, Math.ceil(gains.length * 0.05));
  const largestYearUnits = Math.max(0, ...byYear.values());
  const drawdownGates = Object.fromEntries(DRAWDOWN_THRESHOLDS.map((threshold) => {
    const eligible = gains.filter(({ depth }) => depth + 1e-9 >= threshold);
    const gainUnits = eligible.reduce((sum, { units }) => sum + units, 0);
    return [threshold, { eligibleLots: eligible.length, gainUnits, gainSharePercent: share(gainUnits) }];
  }));
  return { topFivePercentLots: top.length, topFivePercentGainShare: share(top.reduce((a, b) => a + b, 0)),
    largestYearUnits, largestYearGainShare: share(largestYearUnits), drawdownGates };
}

function extremes(prices, fundingIndexes, wait, mark, lot, reserve, labels) {
  let earliest = 0, best = 0, worst = 0;
  let bestLag = 0, worstLag = 0;
  let equalBest = 0;
  const gains = [];
  for (const deposit of fundingIndexes) {
    if (deposit + wait > mark) throw new Error("The comparison must cover every candidate dealing date");
    let lo = deposit, hi = deposit;
    for (let index = deposit + 1; index <= deposit + wait; index++) {
      if (prices[index] < prices[lo]) lo = index;
      if (prices[index] > prices[hi]) hi = index;
    }
    earliest += lot / prices[deposit];
    best += (lot - reserve) / prices[deposit] + reserve / prices[lo];
    worst += (lot - reserve) / prices[deposit] + reserve / prices[hi];
    bestLag += lo - deposit;
    worstLag += hi - deposit;
    if (lo === deposit) equalBest++;
    if (labels) gains.push({ date: labels[deposit].date, depth: labels[deposit].attributionDrawdown,
      units: Math.max(0, reserve / prices[lo] - reserve / prices[deposit]) });
  }
  return { earliest: earliest * prices[mark], best: best * prices[mark], worst: worst * prices[mark],
    meanBestWait: bestLag / fundingIndexes.length, meanWorstWait: worstLag / fundingIndexes.length,
    earliestAlreadyBestPercent: equalBest / fundingIndexes.length * 100,
    ...(labels ? { opportunity: opportunityProfile(gains) } : {}) };
}

function simulatePortfolio(days, prices, rule, coreCents, lot, reserve, initialMonths) {
  const dealingPrices = days.map(({ navIndex }) => prices[navIndex].nav);
  const cut = days.length - 1;
  const funding = days.flatMap((day, i) => day.deposit ? [i] : []);
  const data = { rows: prices, endIndex: days[cut].navIndex };
  const deposits = simulateExtraAllocation("arrival", days, data, { ...rule, budgetCents: coreCents });
  const initial = initialMonths * coreCents * dealingPrices[cut] / dealingPrices[0];
  const compare = (a, b) => combine(deposits.endingValueCents, initial, a, b);
  const bounds = Object.fromEntries(WINDOWS.map((wait) => {
    const raw = extremes(dealingPrices, funding, wait, cut, lot, reserve, days);
    const upper = compare(raw.earliest, raw.best);
    const centsPerUnit = dealingPrices[cut];
    const bps = (units) => units * centsPerUnit / upper.referenceWholeTerminalCents * 1e4;
    return [wait, { raw, upper, lower: compare(raw.earliest, raw.worst),
      largestFundingYearPortfolioBps: bps(raw.opportunity.largestYearUnits),
      gatedPortfolioBps: Object.fromEntries(DRAWDOWN_THRESHOLDS.map((threshold) =>
        [threshold, bps(raw.opportunity.drawdownGates[threshold].gainUnits)])) }];
  }));
  const cap = bounds[63].raw;
  const oneDay = summarizeOneDayValue(funding.map((i) => ({
    earliestValue: lot / dealingPrices[i] * dealingPrices[cut],
    nextDayValue: ((lot - reserve) / dealingPrices[i] + reserve / dealingPrices[i + 1]) * dealingPrices[cut]
  })));
  const realized = Object.fromEntries(SIGNALS.map((key) => {
    const r = simulateExtraAllocation(key, days, data, { ...rule, budgetCents: lot });
    const tolerance = 1e-8 * cap.earliest;
    if (r.investedCents !== r.contributions || r.endingValueCents > cap.best + tolerance || r.endingValueCents < cap.worst - tolerance) {
      throw new Error("A signal result fell outside the stated timing constraints");
    }
    return [key, compare(cap.earliest, r.endingValueCents)];
  }));
  return { fundedMonths: funding.length, bounds, oneDay, realized };
}

function disjoint(rows) {
  let previous = "";
  return rows.filter((row) => {
    if (row.from <= previous) return false;
    previous = row.mark;
    return true;
  });
}

function summarize(rows) {
  return { windows: rows.length,
    oneDay: {
      meanFixedWaitExtraPercent: average(rows.map(({ oneDay }) => oneDay.fixedWaitExtraPercent)),
      meanSymmetricBreakEvenPercent: average(rows.map(({ oneDay }) => oneDay.symmetricBreakEvenPercent).filter(Number.isFinite)),
      windowsWhereOracleReachesHalfPercentExtraEdge: rows.filter(({ oneDay }) =>
        oneDay.symmetricAccuracyForHalfPercentExtraEdge !== null).length
    },
    bounds: Object.fromEntries(WINDOWS.map((key) => {
      const samples = rows.map(({ bounds, fundedMonths }) => ({ ...bounds[key], fundedMonths }));
      const upper = samples.map((row) => row.upper.wholePortfolioDeltaBps);
      return [key, {
        meanUpperPortfolioBps: average(upper),
        highestUpperPortfolioBps: upper.length ? rounded(Math.max(...upper)) : null,
        meanLowerPortfolioBps: average(samples.map((row) => row.lower.wholePortfolioDeltaBps)),
        meanUpperExtraPercent: average(samples.map((row) => row.upper.extraOnlyDeltaPercent)),
        meanEarliestAlreadyBestPercent: average(samples.map((row) => row.raw.earliestAlreadyBestPercent)),
        meanBestWait: average(samples.map((row) => row.raw.meanBestWait)),
        opportunity: {
          meanTopFivePercentGainShare: average(samples.map(({ raw }) => raw.opportunity.topFivePercentGainShare).filter(Number.isFinite)),
          meanLargestYearGainShare: average(samples.map(({ raw }) => raw.opportunity.largestYearGainShare).filter(Number.isFinite)),
          meanUpperPortfolioBpsWithoutLargestYear: average(samples.map((row) =>
            Math.max(0, row.upper.wholePortfolioDeltaBps - row.largestFundingYearPortfolioBps))),
          drawdownGates: Object.fromEntries(DRAWDOWN_THRESHOLDS.map((threshold) => [threshold, {
            meanEligibleLotsPercent: average(samples.map(({ fundedMonths, raw }) =>
              100 * raw.opportunity.drawdownGates[threshold].eligibleLots / fundedMonths)),
            meanShareOfUpperGainPercent: average(samples.map(({ raw }) =>
              raw.opportunity.drawdownGates[threshold].gainSharePercent).filter(Number.isFinite)),
            meanUpperPortfolioBps: average(samples.map(({ gatedPortfolioBps }) => gatedPortfolioBps[threshold]))
          }]))
        }
      }];
    })),
    realized: Object.fromEntries(SIGNALS.map((key) => [key,
      { meanWholePortfolioDeltaBps: average(rows.map((row) => row.realized[key].wholePortfolioDeltaBps)) }])) };
}

function buildTopUpTimingBound(options) {
  const { open: modeled, observedPrices, rule } = prepareExtraAllocation(options);
  const extraPercent = options.extraPercent ?? 25;
  const initialMonths = options.initialMonths ?? 24;
  if (rule.capMode !== "unlimited" || options.sharedQuota || Object.keys(options.dealing?.ordinaryCentsByDate ?? {}).length ||
      rule.waitSessions > 63 || rule.purchaseFeeBps !== 0 || rule.cashAnnualYieldPercent !== 0) {
    throw new Error("The hindsight bound requires no quotas, fees or cash yield, and at most 63 days of waiting");
  }
  if (!Number.isInteger(extraPercent) || extraPercent < 1 || extraPercent > 100 || !Number.isInteger(initialMonths) ||
      initialMonths < 0 || initialMonths > 120 || rule.reservePercent <= 0 || rule.reservePercent >= 100) {
    throw new Error("Invalid held position, extra funding or reserve proportion");
  }
  const lot = Math.floor(rule.budgetCents * extraPercent / 100);
  const reserve = Math.floor(lot * rule.reservePercent / 100);
  if (Math.min(reserve, lot - reserve) < rule.minOrderCents) throw new Error("Both tranches must meet the modeled order minimum");
  const open = labelPriorYear(modeled, options.market);
  const horizons = HORIZONS.map((years) => {
    const rows = [];
    for (let year = rule.fromYear; startYear(year + years) <= rule.through; year++) {
      const from = startYear(year), until = startYear(year + years);
      const first = open.findIndex((row) => row.date >= from);
      const cutoff = open.findIndex((row) => row.date >= until);
      if (first < 0 || cutoff < 0 || !open[cutoff - 1 + 63]) continue;
      const days = open.slice(first, cutoff + 63).map((row) => row.date < until ? row : { ...row, deposit: false });
      if (days.filter((row) => row.deposit).length !== years * 12) continue;
      rows.push({ from, until, mark: days.at(-1).date,
        ...simulatePortfolio(days, observedPrices, rule, rule.budgetCents, lot, reserve, initialMonths) });
    }
    return { years, rolling: summarize(rows), disjoint: summarize(disjoint(rows)), windows: rows };
  });
  return { version: "top-up-timing-bound-v1", nonDeployable: true, rule: { ...rule, extraPercent, initialMonths, boundedWaits: WINDOWS }, horizons };
}

module.exports = { buildTopUpTimingBound, extremes, opportunityProfile };
