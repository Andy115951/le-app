const LOOKBACK = 252;
const DAY_MS = 86_400_000;
const REVIEW_LEVEL = 10;
const MONEY_EPSILON = 1e-8;
const CANDIDATES = Object.freeze({
  dca: null,
  reserveOnly: [],
  add15: [15],
  add20: [20],
  add15And20: [15, 20]
});

function dateMs(date) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const time = Date.parse(date + "T00:00:00Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? time : NaN;
}

function parseQqqAdjustedCloseCsv(text) {
  const split = (line) => line.split(",").map((cell) => cell.trim().replace(/^"([^"]*)"$/, "$1"));
  const [header, ...lines] = text.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  const columns = split(header);
  const dateIndex = columns.indexOf("Date");
  const closeIndex = columns.indexOf("Adj Close");
  if (dateIndex < 0 || closeIndex < 0) throw new Error("Expected Date and Adj Close columns");
  return lines.filter((line) => line.trim()).map((line) => {
    const cells = split(line);
    return { date: cells[dateIndex], adjustedClose: Number(cells[closeIndex]) };
  }).sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

function findDrawdownWindows(sessions, resetMode) {
  const signals = new Map();
  let episode = null;
  for (let i = LOOKBACK; i < sessions.length; i++) {
    const row = sessions[i];
    const recentPeak = Math.max(...sessions.slice(i - LOOKBACK, i).map((day) => day.adjustedClose));
    if (episode && (resetMode === "recover" ? row.adjustedClose >= episode.peak :
      row.adjustedClose > recentPeak * (1 - REVIEW_LEVEL / 100))) episode = null;

    if (!episode && row.adjustedClose <= recentPeak * (1 - REVIEW_LEVEL / 100)) {
      // Do not declare a new signal when the first eligible observation is already underwater.
      episode = { id: row.date, peak: recentPeak, touched: new Set(i === LOOKBACK ? [15, 20] : []) };
    }
    if (!episode) continue;

    const crossed = [15, 20].filter((level) => !episode.touched.has(level) &&
      row.adjustedClose <= episode.peak * (1 - level / 100));
    if (crossed.length) {
      crossed.forEach((level) => episode.touched.add(level));
      signals.set(i, {
        date: row.date,
        episodeId: episode.id,
        levels: crossed,
        drawdownPercent: (row.adjustedClose / episode.peak - 1) * 100
      });
    }
  }
  return signals;
}

function getExtraBuyAllowance({
  availableCash, trancheLimit, episodeRemaining, episodeBudget, episodeSpent,
  nasdaqValue, portfolioValue, maxNasdaqWeightPercent, targetNasdaqValue
}) {
  const nonnegative = (n) => Number.isFinite(n) && n >= 0;
  const hasBudgetInputs = episodeBudget !== undefined || episodeSpent !== undefined;
  if ((hasBudgetInputs && (episodeRemaining !== undefined || ![episodeBudget, episodeSpent].every(nonnegative))) ||
      (!hasBudgetInputs && !nonnegative(episodeRemaining)) ||
      ![availableCash, trancheLimit, nasdaqValue, portfolioValue].every(nonnegative) ||
      portfolioValue <= 0 || nasdaqValue + availableCash > portfolioValue + MONEY_EPSILON ||
      (targetNasdaqValue !== undefined && !nonnegative(targetNasdaqValue)) ||
      !Number.isFinite(maxNasdaqWeightPercent) || maxNasdaqWeightPercent < 0 || maxNasdaqWeightPercent > 100) {
    throw new Error("Invalid values for a cash-funded portfolio allocation");
  }
  // Reserved cash is already part of the portfolio: deploying it does not increase the denominator.
  const headroom = Math.max(0, portfolioValue * maxNasdaqWeightPercent / 100 - nasdaqValue);
  const remaining = hasBudgetInputs ? Math.max(0, episodeBudget - episodeSpent) : episodeRemaining;
  const beforeEpisode = Math.min(availableCash, trancheLimit);
  const beforeValueGap = Math.min(beforeEpisode, remaining);
  const valueGap = targetNasdaqValue === undefined ? null : Math.max(0, targetNasdaqValue - nasdaqValue);
  const beforeConcentration = valueGap === null ? beforeValueGap : Math.min(beforeValueGap, valueGap);
  const amount = Math.min(beforeConcentration, headroom);
  return {
    amount,
    episodeRemaining: remaining,
    beforeEpisode,
    beforeValueGap,
    valueGap,
    beforeConcentration,
    headroom,
    withheldByConcentration: beforeConcentration - amount
  };
}

function simulate(sessions, signals, start, end, limits, monthly, reservePercent, cashAnnualYieldPercent, portfolio, guard) {
  const reserve = limits ? monthly * reservePercent / 100 : 0;
  const tranche = limits?.length ? reserve * 12 / limits.length : 0;
  const ordinaryNasdaq = monthly * (portfolio?.qqqContributionPercent ?? 100) / 100 - reserve;
  const ordinaryOther = monthly - ordinaryNasdaq - reserve;
  let cash = 0;
  let units = (portfolio?.initialNasdaqValue ?? 0) / sessions[start].adjustedClose;
  let otherUnits = portfolio?.initialOtherValue ? portfolio.initialOtherValue / portfolio.otherPrices[start] : 0;
  let contributed = 0;
  let previousMonth = "";
  let previousYear = "";
  let wealth = 0;
  let unitIndex = 1;
  let high = 1;
  let worst = 0;
  let cashWeightSum = 0;
  let highestNasdaqWeight = 0;
  const fills = [];
  let missedForCash = 0;
  let pending = null;
  let targetNasdaqValue = guard?.valuePath?.initialTargetValue;
  const episodeSpend = new Map();
  const decisions = [];
  const gates = {
    episodeBudgetBlocks: 0,
    episodeBudgetReductions: 0,
    valueGapBlocks: 0,
    valueGapReductions: 0,
    concentrationBlocks: 0,
    concentrationReductions: 0,
    concentrationBlockedAmount: 0,
    concentrationReducedAmount: 0,
    fillsAboveCapAfterPriceMove: 0
  };

  for (let i = start; i <= end; i++) {
    const { date, adjustedClose: price } = sessions[i];
    const otherPrice = portfolio?.otherPrices[i] ?? 0;
    const month = date.slice(0, 7);
    const year = date.slice(0, 4);
    if (i > start) {
      const elapsed = (dateMs(date) - dateMs(sessions[i - 1].date)) / DAY_MS;
      cash *= (1 + cashAnnualYieldPercent / 100) ** (elapsed / 365);
      // Measure drawdown net of new contributions, rather than masking losses with deposits.
      unitIndex *= (units * price + otherUnits * otherPrice + cash) / wealth;
      high = Math.max(high, unitIndex);
      worst = Math.min(worst, unitIndex / high - 1);
    }

    const signal = i > start ? signals.get(i - 1) : null;
    const level = signal?.levels.findLast((value) => limits?.includes(value));
    if (guard && pending) {
      const { signalDate, episodeId, level: queuedLevel, amount } = pending;
      const used = Math.min(cash, amount);
      if (used > MONEY_EPSILON) {
        const markedWealth = units * price + otherUnits * otherPrice + cash;
        units += used / price;
        cash -= used;
        episodeSpend.set(episodeId, (episodeSpend.get(episodeId) ?? 0) + used);
        const executedNasdaqWeightPercent = units * price / markedWealth * 100;
        if (executedNasdaqWeightPercent > guard.maxNasdaqWeightPercent + MONEY_EPSILON) {
          gates.fillsAboveCapAfterPriceMove++;
        }
        fills.push({ signalDate, buyDate: date, level: queuedLevel, amount: used, price, executedNasdaqWeightPercent });
      }
      pending = null;
    } else if (!guard && level !== undefined) {
      const used = Math.min(cash, tranche);
      if (used > 0) {
        units += used / price;
        cash -= used;
        fills.push({ signalDate: signal.date, buyDate: date, level, amount: used, price });
      } else {
        missedForCash++;
      }
    }

    if (month !== previousMonth) {
      if (previousYear && year !== previousYear) {
        units += cash / price;
        cash = 0;
      }
      units += ordinaryNasdaq / price;
      if (ordinaryOther > MONEY_EPSILON) otherUnits += ordinaryOther / otherPrice;
      cash += reserve;
      contributed += monthly;
      if (targetNasdaqValue !== undefined) targetNasdaqValue += guard.valuePath.monthlyTargetIncrease;
      previousMonth = month;
      previousYear = year;
    }
    wealth = units * price + otherUnits * otherPrice + cash;
    cashWeightSum += cash / wealth;
    highestNasdaqWeight = Math.max(highestNasdaqWeight, units * price / wealth * 100);

    const current = guard && i < end ? signals.get(i) : null;
    if (current) {
      const limit = getExtraBuyAllowance({
        availableCash: cash,
        trancheLimit: tranche,
        episodeBudget: guard.maxEpisodeExtra,
        episodeSpent: episodeSpend.get(current.episodeId) ?? 0,
        nasdaqValue: units * price,
        portfolioValue: wealth,
        maxNasdaqWeightPercent: guard.maxNasdaqWeightPercent,
        targetNasdaqValue
      });
      if (limit.beforeEpisode <= MONEY_EPSILON) missedForCash++;
      else if (limit.beforeValueGap <= MONEY_EPSILON) gates.episodeBudgetBlocks++;
      else if (limit.beforeValueGap < limit.beforeEpisode - MONEY_EPSILON) gates.episodeBudgetReductions++;
      if (limit.beforeValueGap > MONEY_EPSILON) {
        if (limit.beforeConcentration <= MONEY_EPSILON) gates.valueGapBlocks++;
        else if (limit.beforeConcentration < limit.beforeValueGap - MONEY_EPSILON) gates.valueGapReductions++;
      }
      if (limit.beforeConcentration > MONEY_EPSILON) {
        if (limit.amount <= MONEY_EPSILON) {
          gates.concentrationBlocks++;
          gates.concentrationBlockedAmount += limit.withheldByConcentration;
        } else if (limit.withheldByConcentration > MONEY_EPSILON) {
          gates.concentrationReductions++;
          gates.concentrationReducedAmount += limit.withheldByConcentration;
        }
      }
      const signalDate = current.date;
      const picked = current.levels.at(-1);
      decisions.push({
        signalDate, episodeId: current.episodeId, level: picked,
        ...(targetNasdaqValue === undefined ? {} : { targetNasdaqValue }),
        ...limit
      });
      if (limit.amount > MONEY_EPSILON) {
        pending = { signalDate, episodeId: current.episodeId, level: picked, amount: limit.amount };
      }
    }
  }

  return {
    contributed,
    endingWealth: wealth,
    endingCash: cash,
    endingUnits: units,
    maxDrawdownPercent: worst * 100,
    meanCashWeightPercent: cashWeightSum / (end - start + 1) * 100,
    ...(portfolio ? {
      endingNasdaqWeightPercent: units * sessions[end].adjustedClose / wealth * 100,
      highestNasdaqWeightPercent: highestNasdaqWeight
    } : {}),
    ...(guard ? { gates, decisions } : {}),
    missedForCash,
    fills
  };
}

function buildDcaDrawdownStudy({
  sessions, evaluationStart, evaluationEnd,
  monthlyContribution = 1000, reservePercent = 20, cashAnnualYieldPercent = 0, resetMode = "recover", portfolio
}) {
  if (!Number.isFinite(dateMs(evaluationStart)) || !Number.isFinite(dateMs(evaluationEnd)) ||
      evaluationStart > evaluationEnd || !Number.isFinite(monthlyContribution) || monthlyContribution <= 0 ||
      !Number.isFinite(reservePercent) || reservePercent < 0 || reservePercent >= 100 ||
      !Number.isFinite(cashAnnualYieldPercent) || cashAnnualYieldPercent < 0 ||
      !["recover", "rolling"].includes(resetMode) || !Array.isArray(sessions)) {
    throw new Error("Invalid evaluation dates or simulation parameters");
  }
  sessions.forEach((row, i) => {
    if (!Number.isFinite(dateMs(row?.date)) || !Number.isFinite(row.adjustedClose) || row.adjustedClose <= 0 ||
        (i > 0 && row.date <= sessions[i - 1].date)) throw new Error("Expected ordered adjusted QQQ closes at row " + (i + 1));
  });
  const start = sessions.findIndex(({ date }) => date >= evaluationStart);
  const end = sessions.findLastIndex(({ date }) => date <= evaluationEnd);
  if (start < LOOKBACK || end < start || sessions.at(-1).date < evaluationEnd) {
    throw new Error("Need 252 warmup sessions and full coverage through the evaluation end");
  }

  const allocation = portfolio ? prepareAllocation(portfolio, sessions, start, end, reservePercent) : null;
  const signals = findDrawdownWindows(sessions.slice(0, end + 1), resetMode);
  const strategies = Object.fromEntries(Object.entries(CANDIDATES).map(([name, levels]) => [
    name,
    simulate(sessions, signals, start, end, levels, monthlyContribution, reservePercent, cashAnnualYieldPercent, allocation)
  ]));
  if (allocation) {
    const { maxEpisodeExtra, maxNasdaqWeightPercent, valuePath } = allocation;
    strategies.addWithEpisodeBudget = simulate(sessions, signals, start, end, CANDIDATES.add15And20,
      monthlyContribution, reservePercent, cashAnnualYieldPercent, allocation, { maxEpisodeExtra, maxNasdaqWeightPercent: 100 });
    strategies.addWithConcentrationCap = simulate(sessions, signals, start, end, CANDIDATES.add15And20,
      monthlyContribution, reservePercent, cashAnnualYieldPercent, allocation, { maxEpisodeExtra, maxNasdaqWeightPercent });
    if (valuePath) {
      strategies.addWithValueGap = simulate(sessions, signals, start, end, CANDIDATES.add15And20,
        monthlyContribution, reservePercent, cashAnnualYieldPercent, allocation,
        { maxEpisodeExtra, maxNasdaqWeightPercent, valuePath });
    }
  }
  const opportunities = [...signals].filter(([index]) => index >= start)
    .map(([index, { episodeId, ...signal }]) => ({
      ...signal, ...(allocation ? { episodeId } : {}), buyDate: index < end ? sessions[index + 1].date : null
    }));
  const { otherPrices, ...portfolioSettings } = allocation || {};
  return {
    firstSession: sessions[start].date,
    lastSession: sessions[end].date,
    parameters: {
      monthlyContribution, reservePercent, cashAnnualYieldPercent, resetMode, lookback: LOOKBACK,
      ...(allocation ? { portfolio: portfolioSettings } : {})
    },
    opportunities,
    strategies
  };
}

function prepareAllocation({
  qqqContributionPercent, maxEpisodeExtra, maxNasdaqWeightPercent, initialNasdaqValue = 0, initialOtherValue = 0,
  otherSessions, valuePath
}, sessions, start, end, reservePercent) {
  if (!Number.isFinite(qqqContributionPercent) || qqqContributionPercent < reservePercent || qqqContributionPercent > 100 ||
      ![maxEpisodeExtra, initialNasdaqValue, initialOtherValue].every((n) => Number.isFinite(n) && n >= 0) ||
      !Number.isFinite(maxNasdaqWeightPercent) || maxNasdaqWeightPercent < 0 || maxNasdaqWeightPercent > 100 ||
      (otherSessions != null && !Array.isArray(otherSessions))) throw new Error("Invalid portfolio parameters");
  let path;
  if (valuePath !== undefined) {
    const { initialTargetValue, monthlyTargetIncrease } = valuePath ?? {};
    if (![initialTargetValue, monthlyTargetIncrease].every((n) => Number.isFinite(n) && n >= 0)) {
      throw new Error("Provide a nonnegative initialTargetValue and monthlyTargetIncrease for the value path");
    }
    path = { initialTargetValue, monthlyTargetIncrease };
  }
  const other = new Map();
  for (const row of otherSessions ?? []) {
    if (!Number.isFinite(dateMs(row?.date)) || !Number.isFinite(row.adjustedClose) || row.adjustedClose <= 0 || other.has(row.date)) {
      throw new Error("Expected unique dates and positive adjusted closes in the diversifier series");
    }
    other.set(row.date, row.adjustedClose);
  }
  const otherPrices = [];
  if (qqqContributionPercent < 100 || initialOtherValue > 0) {
    for (let i = start; i <= end; i++) {
      const price = other.get(sessions[i].date);
      if (!price) throw new Error("Missing diversifier close on " + sessions[i].date);
      otherPrices[i] = price;
    }
  }
  return { qqqContributionPercent, maxEpisodeExtra, maxNasdaqWeightPercent, initialNasdaqValue, initialOtherValue, otherPrices,
    ...(path ? { valuePath: path } : {}) };
}

module.exports = { buildDcaDrawdownStudy, getExtraBuyAllowance, parseQqqAdjustedCloseCsv };
