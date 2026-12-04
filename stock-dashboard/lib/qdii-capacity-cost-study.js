const { isDate } = require("./drawdown-vxn-study");

const DAY_MS = 86_400_000;
const cents = (v) => Number.isSafeInteger(v) && v >= 0;
const dateAfter = (date, days) => new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
const daysFrom = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY_MS;
const round = (v) => v === null ? null : Number(v.toFixed(4));
const mean = (values) => values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null;
const validFeeBps = (n) => Number.isFinite(n) && n >= 0 && n <= 500;

function serviceFeeRetention(terms, fillDate, markDate) {
  const factor = (bps, days) => (1 - bps / 10_000) ** (days / 365);
  if (!terms.serviceFeeSchedule?.length) {
    return factor(terms.annualExtraFeeBps, Math.min(daysFrom(fillDate, markDate), terms.serviceFeeMaxDays ?? Infinity));
  }
  // Each change is effective for all outstanding fills on the stated date.
  let since = fillDate, bps = terms.annualExtraFeeBps, retention = 1;
  for (const { effectiveOn, annualFeeBps } of terms.serviceFeeSchedule) {
    if (effectiveOn >= markDate) break;
    if (effectiveOn > since) {
      retention *= factor(bps, daysFrom(since, effectiveOn));
      since = effectiveOn;
    }
    bps = annualFeeBps;
  }
  return retention * factor(bps, daysFrom(since, markDate));
}

function allocatePurchase(days, terms, principal, first, end) {
  const fills = [];
  let remaining = principal;
  for (let i = first; i <= end && remaining >= terms.minOrderCents; i++) {
    const { date } = days[i];
    const left = terms.dailyCapCents - (terms.ordinaryCentsByDate?.[date] ?? 0);
    const amount = Math.min(remaining, left);
    if (amount < terms.minOrderCents) continue;
    remaining -= amount;
    fills.push({ date, amount, index: i, net: amount / (1 + terms.purchaseFeeBps / 10_000) });
  }
  return { fills, remaining };
}

function scorePurchase(days, terms, principal, first, end, priceBasis) {
  const { fills, remaining } = allocatePurchase(days, terms, principal, first, end);
  const price = (row) => priceBasis === "classNav" ? row.navByClass[terms.id] : row.nav;
  const markDate = days[end].date;
  let value = remaining;
  let feesCents = 0;
  for (const fill of fills) {
    feesCents += fill.amount - fill.net;
    const retention = serviceFeeRetention(terms, fill.date, markDate);
    value += fill.net * price(days[end]) / price(days[fill.index]) * retention;
  }
  return {
    terminalCents: value, filledCents: principal - remaining, uninvestedCents: remaining, orderDays: fills.length,
    daysToComplete: remaining ? null : fills.at(-1).index - first + 1,
    weightedWaitDays: fills.length ? fills.reduce((sum, f) => sum + (f.index - first) * f.amount, 0) / (principal - remaining) : null,
    purchaseFeesCents: feesCents
  };
}

function validateTerms(terms, priceBasis) {
  if (!terms || !/^[A-Za-z0-9_-]+$/.test(terms.id ?? "") || !cents(terms.dailyCapCents) ||
      !cents(terms.minOrderCents) || terms.minOrderCents < 1 ||
      !validFeeBps(terms.purchaseFeeBps) || !validFeeBps(terms.annualExtraFeeBps) ||
      (terms.serviceFeeMaxDays != null && !cents(terms.serviceFeeMaxDays)) ||
      (terms.serviceFeeSchedule !== undefined && (!Array.isArray(terms.serviceFeeSchedule) || !terms.serviceFeeSchedule.length ||
        terms.serviceFeeMaxDays != null || priceBasis === "classNav" || terms.serviceFeeSchedule.some((row, i, all) =>
          !isDate(row?.effectiveOn) || !validFeeBps(row.annualFeeBps) || (i > 0 && all[i - 1].effectiveOn >= row.effectiveOn)))) ||
      (priceBasis === "classNav" && terms.annualExtraFeeBps !== 0) ||
      Object.entries(terms.ordinaryCentsByDate ?? {}).some(([date, n]) => !isDate(date) || !cents(n) || n > terms.dailyCapCents)) {
    throw new Error("Invalid capacity/fee terms; observed class NAV must not be charged recurring fees twice");
  }
}

function cashDragSensitivity(principal, settings, firstDate) {
  // Deterministic price paths separate entry delay from fee drag; they are not forecasts.
  const dates = Array.from({ length: 3653 }, (_, i) => dateAfter(firstDate, i))
    .filter((date) => ![0, 6].includes(new Date(date).getUTCDay()));
  const termsWithoutOrdinaryOrders = settings.map((terms) => ({ ...terms, ordinaryCentsByDate: {} }));
  return [0, 4, 8, 15].map((annualGrowthPercent) => {
    const series = dates.map((date) => ({ date,
      nav: (1 + annualGrowthPercent / 100) ** (daysFrom(dates[0], date) / 365) }));
    return { annualGrowthPercent, horizons: [5, 10].map((years) => {
      const mark = dateAfter(series[0].date, 365 * years);
      const end = series.findIndex((row) => row.date >= mark);
      if (end < 0) return { years, status: "insufficient_calendar" };
      const outcomes = termsWithoutOrdinaryOrders.map((terms) => scorePurchase(series, terms, principal, 0, end, "commonProxy"));
      return { years, challengerDeltaPercent: round((outcomes[1].terminalCents / outcomes[0].terminalCents - 1) * 100) };
    }) };
  });
}

function buildQdiiCapacityCostStudy({ days, priceBasis, terms, principalCents, evaluationStart, evaluationEnd, holdingDays = 365,
  syntheticFeeComparison = false, syntheticStartDate }) {
  if (!["commonProxy", "classNav"].includes(priceBasis) || !Array.isArray(terms) || terms.length !== 2 ||
      !cents(principalCents) || principalCents < 1 || principalCents > 100_000_000 ||
      !isDate(evaluationStart) || !isDate(evaluationEnd) || evaluationStart > evaluationEnd ||
      ![90, 182, 365].includes(holdingDays) || (syntheticFeeComparison && priceBasis !== "commonProxy") ||
      (syntheticStartDate !== undefined && (!syntheticFeeComparison || !isDate(syntheticStartDate)))) {
    throw new Error("Invalid paired capacity study parameters");
  }
  for (const term of terms) validateTerms(term, priceBasis);
  if (terms[0].id === terms[1].id || !Array.isArray(days) || days.length < 2 ||
      days[0]?.date > evaluationStart || days.at(-1)?.date < evaluationEnd || days.some((row, i) =>
        !isDate(row?.date) || (i && days[i - 1].date >= row.date) ||
        (priceBasis === "commonProxy" ? !Number.isFinite(row.nav) || row.nav <= 0 :
          terms.some(({ id }) => !Number.isFinite(row.navByClass?.[id]) || row.navByClass[id] <= 0)))) {
    throw new Error("Need strictly ascending common dealing dates and complete positive prices for both classes");
  }
  const series = days.filter(({ date }) => date <= evaluationEnd);
  const events = [];
  for (let start = 0; start < series.length; start++) {
    const { date } = series[start];
    if (date < evaluationStart || date.slice(0, 7) === series[start - 1]?.date.slice(0, 7)) continue;
    const mark = series.findIndex((row) => row.date >= dateAfter(date, holdingDays));
    if (mark < 0) continue;
    const outcomes = terms.map((row) => scorePurchase(series, row, principalCents, start, mark, priceBasis));
    events.push({ date, mark: series[mark].date, outcomes: Object.fromEntries(terms.map(({ id }, i) => [id, outcomes[i]])),
      challengerDeltaPercent: (outcomes[1].terminalCents / outcomes[0].terminalCents - 1) * 100 });
  }
  let priorMark = "";
  const disjoint = events.filter((row) => {
    if (row.date <= priorMark) return false;
    priorMark = row.mark;
    return true;
  });
  const summarize = (rows) => ({ samples: rows.length,
    meanChallengerDeltaPercent: round(mean(rows.map((row) => row.challengerDeltaPercent))),
    worstChallengerDeltaPercent: rows.length ? round(Math.min(...rows.map((row) => row.challengerDeltaPercent))) : null,
    bestChallengerDeltaPercent: rows.length ? round(Math.max(...rows.map((row) => row.challengerDeltaPercent))) : null,
    challengerAhead: rows.filter((row) => row.challengerDeltaPercent > 1e-8).length });
  return { version: "qdii-capacity-cost-v1", priceBasis, reference: terms[0].id, challenger: terms[1].id,
    holdingDays, principalCents, rolling: summarize(events), disjoint: summarize(disjoint), events,
    feeAndDriftScenarios: syntheticFeeComparison ? cashDragSensitivity(principalCents, terms, syntheticStartDate ?? series.at(-1).date) : null };
}

module.exports = { buildQdiiCapacityCostStudy };
