const { groupDecisionWindows } = require("./top-up-alert-split");
const { configureCapacity } = require("./qdii-southern-terms-replay");
const { fillTrace } = require("./top-up-burst-study");
const { costExposure, netEdge } = require("./top-up-joint-friction");

const EPS = 1e-8;
const mean = (xs) => xs.length ? xs.reduce((sum, value) => sum + value, 0) / xs.length : null;
const group = (rows) => groupDecisionWindows(rows.map((row) => ({ ...row,
  signal: Date.parse(row.alert), mark: Date.parse(row.markDate) })));

function prepareReplay(rows, protocol, report) {
  if (report?.scope !== "rmb_fund_shallow_alert_same_fills_valuation_transfer_not_orders" ||
      report.threshold !== 7.5 || report.targetThreshold !== 10 || report.waitDays !== 22 ||
      report.settlementBuffer !== 5 || report.shiftPremiumBps !== 10 || report.through !== rows.at(-1)?.date) {
    throw new Error("Use the unchanged shallow-alert transfer and identical dealing rows");
  }
  const position = new Map(rows.map(({ date }, i) => [date, i]));
  const capacity = Object.fromEntries(Object.keys(Object.values(report.lots)[0].summary).map((mode) =>
    [mode, configureCapacity(rows, protocol, mode)]));
  const matched = (lot) => {
    const events = lot.events.filter(({ outcomes }) => Object.values(outcomes).every((outcome) =>
      Number.isFinite(outcome?.indexOnFundCalendarEdgePercent)));
    if (events.length !== lot.pairedAcrossCapacity) throw new Error("The paired transfer sample changed");
    return events.map((event) => {
      const first = position.get(event.firstOpen), mark = position.get(event.markDate);
      if (mark - first !== report.waitDays + report.settlementBuffer || !Number.isInteger(event.releaseLag) ||
          event.releaseLag < 0 || event.releaseLag > report.waitDays) throw new Error("The original common mark or release changed");
      return { ...event, first, mark };
    });
  };
  return { capacity, matched };
}

function priceWindow(book, start, mark, principal, protocol, lag, bps) {
  const days = book.slice(start, mark + 1).map((row, i) => ({ ...row, i, deposit: i === 0 }));
  const earliest = fillTrace(days, principal, protocol);
  const alternative = fillTrace(days, principal, protocol, [lag]);
  if (earliest.invested !== principal || alternative.invested !== principal) return null;
  const { earliestUnits, candidateUnits, movedUnits } = costExposure(days.map(({ date, nav }, i) =>
    ({ date, nav, earliestCents: earliest.amounts[i], candidateCents: alternative.amounts[i] })));
  return { earliestUnits, changedFills: movedUnits > 0,
    edgePercent: netEdge(100 * (candidateUnits / earliestUnits - 1), movedUnits / earliestUnits, 0, bps, 0) };
}

module.exports = { EPS, mean, group, prepareReplay, priceWindow };
