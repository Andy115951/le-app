const EPS = 1e-8;
const STARTING_MONTHS = [0, 24];

function markPortfolio(days, trace, fundingByIndex, fee, ordinaryCents, extraCents, grossCap, startingCents) {
  const anchorUnits = startingCents / days[0].nav;
  let ordinaryCash = 0, extraCash = 0, ordinaryUnits = 0, extraUnits = 0;
  let previous = startingCents, wealthIndex = 1, peak = 1, maxDrawdown = 0;
  for (const day of days) {
    const ordinaryFunding = day.deposit ? ordinaryCents : 0;
    const extraIndex = fundingByIndex.get(day.index);
    const extraFunding = extraIndex?.deposit ? extraCents : 0;
    ordinaryCash += ordinaryFunding;
    extraCash += extraFunding;
    const ordinaryFill = grossCap - day.netCapacityCents;
    const extraFill = trace.amounts[extraIndex?.i] ?? 0;
    if (ordinaryFill < 0 || ordinaryFill > ordinaryCash || extraFill > extraCash || extraFill > day.netCapacityCents) {
      throw new Error("Portfolio replay must preserve prior funding, ordinary priority, and the shared daily cap");
    }
    ordinaryCash -= ordinaryFill;
    extraCash -= extraFill;
    ordinaryUnits += ordinaryFill / fee / day.nav;
    extraUnits += extraFill / fee / day.nav;
    const value = (anchorUnits + ordinaryUnits + extraUnits) * day.nav + ordinaryCash + extraCash;
    const cashAdjusted = previous + ordinaryFunding + extraFunding;
    if (cashAdjusted > 0) wealthIndex *= value / cashAdjusted;
    peak = Math.max(peak, wealthIndex);
    maxDrawdown = Math.max(maxDrawdown, (1 - wealthIndex / peak) * 100);
    previous = value;
  }
  const extraValue = extraUnits * days.at(-1).nav;
  if (Math.abs(extraValue - trace.markedFundCents) > EPS * Math.max(1, extraValue)) {
    throw new Error("Portfolio marking must reconcile to the extra sleeve");
  }
  return { endValueCents: previous, extraEndValueCents: extraValue + extraCash, maxDrawdownPercent: maxDrawdown,
    ordinaryUnspentCents: ordinaryCash, extraUnspentCents: extraCash };
}

function buildNormalizedWholePortfolio({ days, plan, earliest, candidates, protocol, grossCap }) {
  const fee = 1 + protocol.purchaseFeeBps / 10000;
  if (!days.length || days.at(-1).date !== plan.at(-1)?.date) throw new Error("Use the same modeled calendar and terminal mark");
  const fundingByIndex = new Map(plan.map((row) => [row.index, row]));
  return { scope: "synthetic_nasdaq_only_portfolio_not_personal",
    from: days[0].date, mark: days.at(-1).date, ordinaryFundingMonths: days.filter(({ deposit }) => deposit).length,
    assumptions: STARTING_MONTHS.map((startingDcaMonths) => {
      const value = (trace) => markPortfolio(days, trace, fundingByIndex, fee, protocol.ordinaryCents, protocol.budgetCents,
        grossCap, startingDcaMonths * protocol.ordinaryCents);
      const base = value(earliest);
      const extraWeight = base.extraEndValueCents / base.endValueCents;
      return { startingDcaMonths, extraWeightAtMarkPercent: extraWeight * 100, earliestDrawdownPercent: base.maxDrawdownPercent,
        policies: Object.fromEntries(Object.entries(candidates).map(([key, trace]) => {
          const comparison = value(trace);
          const extraEdge = (comparison.extraEndValueCents / base.extraEndValueCents - 1) * 10000;
          const portfolioEdge = (comparison.endValueCents / base.endValueCents - 1) * 10000;
          if (Math.abs(portfolioEdge - extraWeight * extraEdge) > EPS ||
              base.ordinaryUnspentCents !== comparison.ordinaryUnspentCents || base.extraUnspentCents !== comparison.extraUnspentCents) {
            throw new Error("Only the extra sleeve can change the whole portfolio comparison");
          }
          return [key, { extraEdgeVsEarliestBps: extraEdge, wholeEdgeVsEarliestBps: portfolioEdge,
            drawdownChangePoints: comparison.maxDrawdownPercent - base.maxDrawdownPercent }];
        })) };
    }) };
}

module.exports = { buildNormalizedWholePortfolio };
