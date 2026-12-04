const { normalizeOpen, simulateExtraAllocation } = require("./extra-allocation-study");
const { visibleDipLags } = require("./top-up-local-forward");

function prepareMarket(market, start) {
  const nav = market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  const open = normalizeOpen(market, nav, { calendarMode: "jointNavProxy", capMode: "unlimited" }, "history")
    .filter(({ date }) => date >= start);
  return { nav, open };
}

function settleLots({ nav, open, lags, waitSessions, reservePercent, settings, cutoffSessions = waitSessions }) {
  const { budgetCents, minOrderCents, cashAnnualYieldPercent } = settings;
  const reserve = Math.floor(budgetCents * reservePercent / 100);
  if (cashAnnualYieldPercent !== 0 || reserve < minOrderCents || budgetCents - reserve < minOrderCents) {
    throw new Error("The settled-lot diagnostic requires executable tranches and no cash yield");
  }
  const funding = open.flatMap(({ deposit }, i) => deposit ? [i] : []);
  if (lags.length !== funding.length) throw new Error("Each funded lot needs a release schedule");
  const totals = { arrival: 0, fixed: 0, signal: 0 };
  let settled = 0, triggered = 0, betterThanArrival = 0, betterThanFixed = 0;
  let latestSettlementDate = null;
  for (const [lot, i] of funding.entries()) {
    const end = open[i + cutoffSessions];
    // Wait for the slowest control, even if the candidate finished early.
    if (!end) break;
    const lag = lags[lot];
    if (!Number.isInteger(lag) || lag < 0 || lag > waitSessions) throw new Error("Invalid release lag for a settled lot");
    const first = nav[open[i].navIndex].nav;
    const fixed = nav[open[i + waitSessions].navIndex].nav;
    const signal = nav[open[i + lag].navIndex].nav;
    totals.arrival += budgetCents / first;
    totals.fixed += (budgetCents - reserve) / first + reserve / fixed;
    totals.signal += (budgetCents - reserve) / first + reserve / signal;
    settled++;
    if (lag < waitSessions) triggered++;
    if (signal < first) betterThanArrival++;
    if (signal < fixed) betterThanFixed++;
    latestSettlementDate = end.date;
  }
  // A common proportional fee and a later common index mark cancel in the ratios.
  const report = { scope: "settled_extra_lots_diagnostic_only", fundedLots: funding.length, settledLots: settled,
    pendingLots: funding.length - settled, latestSettlementDate,
    outcomes: settled ? { triggered, atDeadline: settled - triggered, betterThanArrival, betterThanFixed,
      signalVsArrivalPercent: (totals.signal / totals.arrival - 1) * 100,
      signalVsFixedPercent: (totals.signal / totals.fixed - 1) * 100 } : null };
  return { report, totals };
}

function summarizeSettledIndexLots({ market, feed, localDip }) {
  if (feed.start !== localDip.start) throw new Error("The settled comparison requires a common funding start");
  const { nav, open } = prepareMarket(market, feed.start);
  const { settings } = feed;
  const reviewLags = open.length ? simulateExtraAllocation("review15And20", open,
    { rows: nav, endIndex: open.at(-1).navIndex }, { ...settings, trackSchedule: true }).releaseLags : [];
  const dipLags = visibleDipLags(open, open.map(({ navIndex }) => market[navIndex - 1]?.adjustedClose), localDip.rule);
  const reviewInput = { nav, open, lags: reviewLags, waitSessions: settings.waitSessions,
    reservePercent: settings.reservePercent, settings };
  const dipInput = { nav, open, lags: dipLags, waitSessions: localDip.rule.waitSessions,
    reservePercent: localDip.rule.reservePercent, settings };
  const review = settleLots(reviewInput), dip = settleLots(dipInput);
  const cutoffSessions = Math.max(reviewInput.waitSessions, dipInput.waitSessions);
  const a = cutoffSessions === reviewInput.waitSessions ? review : settleLots({ ...reviewInput, cutoffSessions });
  const b = cutoffSessions === dipInput.waitSessions ? dip : settleLots({ ...dipInput, cutoffSessions });
  const { fundedLots, settledLots, pendingLots, latestSettlementDate } = a.report;
  if (fundedLots !== b.report.fundedLots || settledLots !== b.report.settledLots ||
      latestSettlementDate !== b.report.latestSettlementDate || a.totals.arrival !== b.totals.arrival) {
    throw new Error("The paired diagnostic must use the same settled lots and baseline");
  }
  return { settledReview: review.report, settledDip: dip.report,
    settledCommon: { scope: "common_settled_extra_lots_diagnostic_only", cutoffSessions,
      fundedLots, settledLots, pendingLots, latestSettlementDate,
      outcomes: settledLots ? { review15And20: a.report.outcomes, localDip3: b.report.outcomes,
        reviewVsDipPercent: (a.totals.signal / b.totals.signal - 1) * 100 } : null } };
}

module.exports = { summarizeSettledIndexLots };
