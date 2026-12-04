const { fundingSchedule } = require("./top-up-local-reset-review");
const { priceSparseFriction } = require("./top-up-day28-sparse-consensus");
const { configureCapacity } = require("./qdii-southern-terms-replay");
const { WAIT, SETTLEMENT } = require("./top-up-pullback-ladder");

const EPS = 1e-8;

function accessCases(size) {
  const order = Array.from({ length: size }, (_, i) => i);
  return { onTime: [[]], oneMiss: order.map((i) => [i]),
    twoMisses: order.flatMap((i) => order.slice(i + 1).map((j) => [i, j])), allMiss: [order] };
}

function checkMixedAccess({ rows, protocol, trainingThrough, from, policies, lots }) {
  if (trainingThrough >= from || protocol.waitSessions !== WAIT || protocol.reservePercent !== 50) {
    throw new Error("Complete training before mixed-access scoring under the same half-lot protocol");
  }
  const mark = rows.at(-1).date;
  const receipts = fundingSchedule(rows, from, mark, "28").filter(({ index }) => rows[index + 1 + WAIT + SETTLEMENT]);
  if (!receipts.length) return { status: "no_common_mature_months" };
  const months = receipts.map(({ nominal }) => nominal.slice(0, 7));
  const capacity = configureCapacity(rows, protocol, "announced");
  const forecasts = Object.fromEntries(Object.entries(policies).map(([key, choose]) => [key,
    receipts.map(({ index }) => [0, 1].map((offset) => {
      const lag = choose(rows[index + offset], offset);
      if (!Number.isInteger(lag) || lag < 0 || lag > WAIT) throw new Error("Each policy must choose an eligible wait");
      return lag;
    }))]));
  const byPattern = Object.fromEntries(Object.entries(accessCases(receipts.length)).map(([pattern, cases]) => {
    const outcomes = cases.map((missed) => {
      const late = new Set(missed);
      const offsets = receipts.map((_, i) => Number(late.has(i)));
      const starts = new Set(receipts.map(({ index }, i) => index + offsets[i]));
      if (starts.size !== receipts.length) throw new Error("Shifted receipts must stay distinct");
      const plan = capacity.map((row, i) => ({ ...row, i, deposit: starts.has(i) }));
      const priced = Object.fromEntries(Object.entries(forecasts).map(([key, decisions]) => {
        const lags = decisions.map((pair, i) => pair[offsets[i]]);
        return [key, Object.fromEntries(lots.map((lot) => [lot,
          priceSparseFriction(plan, lot, protocol, lags, false)?.netAt10BpsPercent ?? null]))];
      }));
      return { missed: missed.map((i) => months[i]), priced };
    });
    const summarize = (key, lot) => {
      const priced = outcomes.flatMap(({ missed, priced }) => priced[key][lot] === null ? [] :
        [{ missed, edgePercent: priced[key][lot] }]);
      const worst = priced.reduce((a, b) => !a || b.edgePercent < a.edgePercent ? b : a, null);
      const best = priced.reduce((a, b) => !a || b.edgePercent > a.edgePercent ? b : a, null);
      const positive = priced.filter(({ edgePercent }) => edgePercent > EPS).length;
      const negative = priced.filter(({ edgePercent }) => edgePercent < -EPS).length;
      return { positive, negative, ties: priced.length - positive - negative, unpriced: cases.length - priced.length,
        meanEdgePercent: priced.length ? priced.reduce((sum, row) => sum + row.edgePercent, 0) / priced.length : null,
        worst, best };
    };
    return [pattern, { cases: cases.length, policies: Object.fromEntries(Object.keys(forecasts).map((key) => [key,
      Object.fromEntries(lots.map((lot) => [lot, summarize(key, lot)]))])) }];
  }));
  return { scope: "exhaustive_single_and_double_cutoff_miss_stress_not_a_probability", months, mark, byPattern };
}

module.exports = { accessCases, checkMixedAccess };
