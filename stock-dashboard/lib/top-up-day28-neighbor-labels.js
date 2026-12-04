const { actionablePaydaySchedule } = require("./top-up-actionable-payday");
const { priceSparseFriction } = require("./top-up-day28-sparse-consensus");
const { configureCapacity } = require("./qdii-southern-terms-replay");
const { WAIT } = require("./top-up-pullback-ladder");
const { acceptsReserveSplit } = require("./top-up-actionable-payoffs");
const { auditAllCutoffPatterns } = require("./top-up-actionable-all-cutoffs");
const { auditRobustCutoffOracle } = require("./top-up-cutoff-oracle");

const OFFSETS = [-1, 0, 1];

function neighboringLabelIndices(indices, calendar, markDelay) {
  const centers = indices.filter((i) => {
    if (i < 1 || i + 1 + markDelay >= calendar.length) return false;
    const year = calendar[i].date.slice(0, 4);
    return calendar[i - 1].date.startsWith(year) && calendar[i + 1].date.startsWith(year);
  });
  const neighbors = centers.flatMap((i) => OFFSETS.map((offset) => i + offset));
  if (neighbors.some((i, position) => position > 0 && i <= neighbors[position - 1])) {
    throw new Error("Neighbor training lots must be distinct and strictly ordered");
  }
  return { centers, neighbors, omittedMonths: indices.length - centers.length };
}

function replayNoticeAccess({ rows, protocol, trainingThrough, from, policies, lots, validatePlan,
  allowReserveSweep = false, auditFills, payday = "28", matchAllPaydays = false, fullCutoffKeys = [], includeCutoffFriction = false,
  includeCutoffOracle = false, includeCutoffAttribution = false }) {
  if (trainingThrough >= from || protocol.waitSessions !== WAIT || !acceptsReserveSplit(protocol, allowReserveSweep)) {
    throw new Error("Training must settle before the first test receipt under the same half-lot protocol");
  }
  const through = rows.at(-1).date;
  const receipts = actionablePaydaySchedule(rows, from, through, { payday, matchAllPaydays, accessOffset: 1 });
  if (!receipts.length) return { status: "no_common_mature_months" };
  const capacity = configureCapacity(rows, protocol, "announced");
  const byMissedCutoff = Object.fromEntries([0, 1].map((offset) => {
    const starts = receipts.map(({ index }) => index + offset), startSet = new Set(starts);
    const plan = capacity.map((row, i) => ({ ...row, i, deposit: startSet.has(i) }));
    const priced = Object.fromEntries(Object.entries(policies).map(([key, choose]) => {
      const lags = starts.map((index) => choose(rows[index], offset));
      if (lags.some((lag) => !Number.isInteger(lag) || lag < 0 || lag > protocol.waitSessions)) {
        throw new Error("Each access policy must choose an eligible wait");
      }
      const waits = lags.flatMap((lag, i) => lag ? [{ date: rows[starts[i]].date, lag }] : []);
      return [key, { waits, byLot: Object.fromEntries(lots.map((lot) => {
        validatePlan?.(plan, lot, protocol, lags);
        const result = priceSparseFriction(plan, lot, protocol, lags);
        const matchedWaitDates = auditFills?.(key, { plan, protocol, lot, lags, observedEdgePercent: result?.netAt10BpsPercent });
        return [lot, matchedWaitDates ? { ...result, matchedWaitDates } : result];
      })) }];
    }));
    return [offset, priced];
  }));
  return { months: receipts.map(({ nominal }) => nominal.slice(0, 7)), mark: through, byMissedCutoff,
    ...(fullCutoffKeys.length ? { allCutoffPatterns: Object.fromEntries(fullCutoffKeys.map((key) =>
      [key, Object.fromEntries(lots.map((lot) => [lot, auditAllCutoffPatterns({ capacity, receipts, lot, protocol,
        includeFriction: includeCutoffFriction, includeAttribution: Array.isArray(includeCutoffAttribution)
          ? includeCutoffAttribution.includes(key) : includeCutoffAttribution,
        choose: (start, offset) => policies[key](rows[start], offset) })]))])) } : {}),
    ...(includeCutoffOracle ? { cutoffOracle: Object.fromEntries(lots.map((lot) =>
      [lot, auditRobustCutoffOracle({ capacity, receipts, lot, protocol })])) } : {}) };
}

module.exports = { neighboringLabelIndices, replayNoticeAccess };
