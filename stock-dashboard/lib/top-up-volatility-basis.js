const { compareVolatilityBlocks, priorVolatilityStates } = require("./top-up-volatility-waits");
const { makeBlocks, prepareBlock } = require("./top-up-threshold-search");
const { repriceLedger } = require("./top-up-shallow-basis");
const { valueInCny } = require("./top-up-fx-attribution");
const { digest } = require("./top-up-forward");

const LOT = 4000, START = "2025-01-01", END_OF_TRAINING = "2024-12-31", EPS = 1e-8;
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
const uncapped = (row) => ({ ...row, headroom: Infinity, minOrderCents: 100 });

function orderedIncrements(edges) {
  const delta = { fundCalendar: edges.fundCalendarUncapped - edges.nativeNdx,
    quotaAndMinimum: edges.ndx - edges.fundCalendarUncapped, dividends: edges.xndx - edges.ndx,
    fx: edges.xndxCny - edges.xndx, fundResidual: edges.fund - edges.xndxCny };
  if (!Object.values(delta).every(Number.isFinite) ||
      Math.abs(Object.values(delta).reduce((a, b) => a + b, 0) - (edges.fund - edges.nativeNdx)) > EPS) {
    throw new Error("Basis changes must reconcile to the relative fund versus native edge");
  }
  return delta;
}

function auditVolatilityBasis({ market, usd, cathay, southern, gross, rates, fromUsd }) {
  const blocks = makeBlocks({ market, rows: usd, from: fromUsd, lot: LOT });
  const states = priorVolatilityStates(usd, market);
  const train = blocks.find((block) => block.through === END_OF_TRAINING), test = blocks.find((block) => block.from === START);
  if (!train || !test) throw new Error("Use the original historical training and evaluation blocks");
  const result = compareVolatilityBlocks({ block: train, states }, { block: test, states });
  if (result?.status !== "scored") throw new Error("The previous NDX fit must reproduce");
  const lags = result.average.fitted.byState;
  const through = [usd.at(-1).date, cathay.at(-1).date, southern.at(-1).date, gross.at(-1).date, rates.at(-1).date].sort()[0];
  const range = (rows) => rows.filter(({ date }) => date >= START && date <= through);
  const native = range(usd), fundRows = { cathay: range(cathay), southern: range(southern) };
  const available = [native, ...Object.values(fundRows)].map((rows) => prepareBlock(rows, null, START, through, LOT));
  if (!available.every(({ months }) => months >= 12)) throw new Error("Require complete funded months on every calendar");
  const lastMonth = available.map(({ fundingMonths }) => fundingMonths.at(-1)).sort()[0];
  const nativeBlock = prepareBlock(native, null, START, through, LOT, lastMonth + "-28");
  const ledgers = (rows, block) => {
    const decisionStates = priorVolatilityStates(rows, market);
    const runs = block.executionLedgerForPolicy((index) => lags[decisionStates[index]]);
    if (!runs.every(Boolean)) throw new Error("All revaluation arms must deploy equal principal");
    return runs;
  };
  const baseline = ledgers(native, nativeBlock);
  const ndx = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const xndx = new Map(gross.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const replay = (rows) => {
    const block = (dealing) => prepareBlock(dealing, null, START, through, LOT, lastMonth + "-28");
    const fundBlock = block(rows), caplessRows = rows.map((row) => uncapped({ ...row, nav: ndx.get(row.date) }));
    const caplessBlock = block(caplessRows);
    if (JSON.stringify(nativeBlock.fundingMonths) !== JSON.stringify(fundBlock.fundingMonths) ||
        JSON.stringify(fundBlock.fundingMonths) !== JSON.stringify(caplessBlock.fundingMonths)) {
      throw new Error("Native and fund calendars must have the same nominal funding months");
    }
    const execution = ledgers(rows, fundBlock), capless = ledgers(caplessRows, caplessBlock);
    const fund = new Map(rows.map(({ date, nav }) => [date, nav]));
    const fx = valueInCny(rows.map(({ date }) => ({ date, nav: xndx.get(date) })), rates);
    const marks = { ndx, xndx, xndxCny: new Map(fx.cny.map(({ date, nav }) => [date, nav])), fund };
    const byPayday = Object.fromEntries(execution.map((row, i) => {
      if (row.payday !== baseline[i].payday || row.payday !== capless[i].payday ||
          row.principal !== baseline[i].principal || row.principal !== capless[i].principal) throw new Error("Funding lanes must match");
      const edges = { nativeNdx: baseline[i].fundEdgePercent, fundCalendarUncapped: capless[i].fundEdgePercent,
        ...repriceLedger(row, marks, fundBlock.mark) };
      return [row.payday, { edges, incrementsPoints: orderedIncrements(edges), executionSha256: digest(JSON.stringify(row.fills)),
        capacityChangedFills: JSON.stringify(row.fills) !== JSON.stringify(capless[i].fills) }];
    }));
    const values = Object.values(byPayday);
    const avg = Object.fromEntries(Object.keys(values[0].edges).map((key) => [key, mean(values.map(({ edges }) => edges[key]))]));
    return { mark: fundBlock.mark, carriedFxMarks: fx.carriedMarks, maxFxAgeDays: fx.oldestAge,
      meanEdgesPercent: avg, meanIncrementsPoints: orderedIncrements(avg), byPayday };
  };
  return { scope: "historical_transfer_attribution_frozen_lags_no_refit", through, from: START, fundingMonths: nativeBlock.fundingMonths,
    nativeMark: nativeBlock.mark, trainingMark: train.mark, lags, ...Object.fromEntries(Object.entries(fundRows).map(([key, rows]) => [key, replay(rows)])) };
}

module.exports = { auditVolatilityBasis, orderedIncrements };
