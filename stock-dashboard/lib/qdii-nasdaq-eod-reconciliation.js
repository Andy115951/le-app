function nasdaqEodReconciliation({ receipts, nasdaqEodDates, market }) {
  const dates = new Set(nasdaqEodDates);
  if (!dates.size) return [];
  const fred = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  return receipts.filter(({ entry }) => entry.kind === "open" && dates.has(entry.date))
    .map(({ entry: { date, priorCloseDate, priorClose } }) => ({ date, priorCloseDate,
      status: !fred.has(priorCloseDate) ? "waiting_for_fred" :
        fred.get(priorCloseDate) !== priorClose ? "fred_mismatch" : "matched" }));
}

module.exports = { nasdaqEodReconciliation };
