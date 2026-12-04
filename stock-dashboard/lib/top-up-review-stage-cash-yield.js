const { stageFillWindows } = require("./top-up-review-stage-fill-signal");
const { weakestWeighted } = require("./top-up-review-stage-unit-weight");

const RATES = [0, 2, 4, 6, 10, 20, 50, 100], EPS = 1e-8, DAY = 86400000;
const total = (xs) => xs.reduce((sum, value) => sum + value, 0);

function cashInterest(amounts, receiptIndices, lot, growth) {
  let cash = 0;
  const deposits = new Map();
  for (const i of receiptIndices) deposits.set(i, (deposits.get(i) ?? 0) + lot);
  for (let i = 0; i < amounts.length; i++) {
    cash += (deposits.get(i) ?? 0) - amounts[i];
    if (cash < 0) throw new Error("Cash accrual cannot fund a purchase before its receipt");
  }
  if (cash !== 0) throw new Error("Cash accrual requires a fully invested principal");
  return total(receiptIndices.map((i) => lot * growth[i])) - total(amounts.map((amount, i) => amount * growth[i]));
}

function carryPanels(rows, cases, rules, lot, protocol) {
  const indices = new Map(rows.map(({ date }, i) => [date, i]));
  return cases.flatMap((row) => {
    if (row.status !== "matched" || !row.fillSignalPaths?.every(Boolean)) return [];
    const mark = indices.get(row.mark);
    const reviews = row.entries.map((date, i) => ({ index: indices.get(date), level: row.stages[i] }));
    const windows = stageFillWindows(rows, reviews, mark, lot, protocol);
    return [{ paths: windows.map(({ span, receipts, receiptIndices, baseline }, p) => {
      if (!receipts.size || receiptIndices.length !== reviews.length ||
          baseline.join() !== row.fillSignalPaths[p].earliest.amounts.join()) {
        throw new Error("Cash repricing must preserve the dated earliest ledger");
      }
      const endpoint = span.at(-1);
      const ages = span.map(({ date }) => (Date.parse(endpoint.date) - Date.parse(date)) / DAY);
      const units = total(span.map(({ nav }, i) => baseline[i] / nav)) / (1 + protocol.purchaseFeeBps / 10000);
      const carry = RATES.map((rate) => {
        const growth = ages.map((days) => Math.expm1(Math.log1p(rate / 100) * days / 365));
        const interest = cashInterest(baseline, receiptIndices, lot, growth);
        return { growth, interest, weight: units + interest / endpoint.nav };
      });
      return Object.fromEntries(rules.map((key) => {
        const { unsettledCents, amounts, edgePercent } = row.fillSignalPaths[p][key];
        if (unsettledCents || !Number.isFinite(edgePercent)) return [key, null];
        const gains = carry.map(({ growth, interest, weight }) => {
          const difference = cashInterest(amounts, receiptIndices, lot, growth) - interest;
          return { weight, edge: (units * edgePercent + 100 * difference / endpoint.nav) / weight };
        });
        if (Math.abs(gains[0].edge - edgePercent) > EPS) throw new Error("Zero carry must reproduce the locked share comparison");
        return [key, gains];
      }));
    }) }];
  });
}

function auditStageCashYield(panels, rules, lot, protocol) {
  return Object.fromEntries(Object.entries(panels).map(([name, { rows, cases }]) => {
    const path = carryPanels(rows, cases, rules, lot, protocol);
    return [name, { matchedRounds: path.length, rules: Object.fromEntries(rules.map((key) => {
      if (!path.length || path.some(({ paths }) => paths.some((lane) => !lane[key]))) return [key, null];
      return [key, Object.fromEntries(RATES.map((rate, i) => {
        const priced = path.map(({ paths }) => paths.map((lane) => lane[key][i]));
        return [rate, { weakestPercent: weakestWeighted(priced, false),
          weakestWithOneRestoredPercent: weakestWeighted(priced, true) }];
      }))];
    })) }];
  }));
}

module.exports = { RATES, cashInterest, auditStageCashYield };
