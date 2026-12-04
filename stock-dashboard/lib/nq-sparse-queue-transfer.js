const { commonValuationDays } = require("./qdii-southern-capacity-transfer");
const { matchedSparseFunding, summarizeSparsePaydays, replaySparseQueue } = require("./nq-southern-sparse-queue");

const CAPS = [20000, 40000];

function auditSparseQueueTransfer({ cohorts, market, protocol, allPaydays = false }) {
  const closes = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  return { scope: "paired_older_nav_only_reuse_of_southern_sparse_rule_hypothetical_cap", authorizesChange: false,
    windows: cohorts.map(({ from, through, funds }) => {
      const scenarios = CAPS.map((grossCents) => {
        const aligned = commonValuationDays(funds, protocol, grossCents);
        const valuations = Object.fromEntries(Object.entries(aligned).map(([name, series]) => [name,
          series.map((row, index) => {
            const { date, priorCloseDate } = row, priorClose = closes.get(priorCloseDate);
            if (!(priorCloseDate < date) || !(priorClose > 0) || !Number.isFinite(priorClose)) {
              throw new Error("Use a verified earlier Nasdaq close for both funds");
            }
            return { ...row, index, priorClose };
          })]));
        const reference = valuations.cathay;
        if (reference[0]?.date < from || reference.at(-1)?.date !== through) {
          throw new Error("Use both funds on exactly the requested common endpoint");
        }
        const { months, lotsByPayday, markIndex } = matchedSparseFunding(reference, protocol.waitSessions, { allPaydays });
        return { grossCents, modeledDays: reference.length, months, mark: reference[markIndex].date,
          funds: Object.fromEntries(Object.entries(valuations).map(([key, rows]) => [key,
            [...new Set([protocol.budgetCents, 40000, 80000])].map((budgetCents) => ({ budgetCents,
              bySchedule: Object.fromEntries(Object.entries(lotsByPayday).map(([day, lots]) =>
                [day, replaySparseQueue(rows, lots, budgetCents, protocol, markIndex)])) }))])) };
      });
      const summary = allPaydays ? summarizeSparsePaydays(scenarios.flatMap(({ funds: valuations }) =>
        Object.values(valuations).flatMap((lots) => lots.map(({ bySchedule }) => bySchedule))), protocol.minRelativeEdgePercent) : null;
      return { from, through, ...(summary ? { allPaydaySummary: summary } : {}), scenarios };
    }) };
}

module.exports = { auditSparseQueueTransfer };
