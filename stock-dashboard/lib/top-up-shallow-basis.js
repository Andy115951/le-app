const { createHash } = require("node:crypto");
const { isDate } = require("./drawdown-vxn-study");
const { valueInCny } = require("./top-up-fx-attribution");
const { priorDrawdowns } = require("./top-up-pullback-ladder");
const { prepareBlock } = require("./top-up-threshold-search");

const LEVELS = [94, 100], EPS = 1e-8;
const BASES = ["ndx", "xndx", "xndxCny", "fund"];
const mean = (values) => values.reduce((sum, x) => sum + x, 0) / values.length;

function repriceLedger({ fills, fundEdgePercent, principal }, valuations, mark) {
  const principalFor = (key) => fills.reduce((sum, row) => sum + row[key], 0);
  const sortedAndFunded = isDate(mark) && fills.every(({ date, earliestCents, candidateCents }, i) => isDate(date) && date <= mark &&
    (!i || date > fills[i - 1].date) && [earliestCents, candidateCents].every((n) => Number.isSafeInteger(n) && n >= 0));
  if (!sortedAndFunded || !(principal > 0) || principalFor("earliestCents") !== principal || principalFor("candidateCents") !== principal) {
    throw new Error("Repricing requires an ordered, fully funded pair of execution ledgers");
  }
  const edges = Object.fromEntries(BASES.map((name) => {
    const marks = valuations[name], terminal = marks.get(mark);
    if (!Number.isFinite(terminal) || !(terminal > 0)) throw new Error(`Missing ${name} terminal mark for ${mark}`);
    let earliest = 0, candidate = 0;
    for (const { date, earliestCents, candidateCents } of fills) {
      const nav = marks.get(date);
      if (!Number.isFinite(nav) || !(nav > 0)) throw new Error(`Missing ${name} mark for a fill on ${date}`);
      earliest += earliestCents / nav;
      candidate += candidateCents / nav;
    }
    // With no cash left and a common mark, the relative terminal value is the relative unit count.
    return [name, 100 * (candidate / earliest - 1)];
  }));
  if (!Number.isFinite(fundEdgePercent) || Math.abs(edges.fund - fundEdgePercent) > EPS) {
    throw new Error("Repricing must reproduce the original fund result");
  }
  return edges;
}

function decompose(edges) {
  return { distributions: edges.xndx - edges.ndx, currency: edges.xndxCny - edges.xndx, residual: edges.fund - edges.xndxCny };
}

function auditShallowBasis({ market, rows, gross, rates, from }) {
  if (![market, rows, gross, rates].every((series) => Array.isArray(series) && series.length) || !isDate(from)) {
    throw new Error("Require nonempty market, fund and currency valuations with a dated start");
  }
  const commonThrough = [rows.at(-1).date, rates.at(-1).date, gross.at(-1).date].sort()[0];
  const commonFrom = [from, rows[0].date, rates[0].date, gross[0].date].sort().at(-1);
  const aligned = rows.filter(({ date }) => date >= commonFrom && date <= commonThrough);
  if (!aligned.length) throw new Error("Price, NAV, total return and FX have no common modeled dealing window");
  const ndx = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const xndx = new Map(gross.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const depths = priorDrawdowns(aligned, market);
  const fund = new Map(aligned.map(({ date, nav }) => [date, nav]));
  const fx = valueInCny(aligned.map(({ date }) => ({ date, nav: xndx.get(date) })), rates);
  const values = { ndx, xndx, xndxCny: new Map(fx.cny.map(({ date, nav }) => [date, nav])), fund };
  const periods = [[2020, "2024-12-31"], [2025, aligned.at(-1).date]];
  const comparisons = periods.flatMap(([year, end]) => {
    if (end < commonFrom || `${year}-01-01` > commonThrough) return [];
    const start = [commonFrom, `${year}-01-01`].sort().at(-1);
    const through = end < commonThrough ? end : commonThrough;
    const block = prepareBlock(aligned, depths, start, through, 4000);
    if (!block.months) return [];
    return [{ from: start, through, mark: block.mark, months: block.months,
      policies: Object.fromEntries(LEVELS.map((bp) => {
        const execution = block.executionLedger(bp);
        if (!execution.every(Boolean)) return [bp, null];
        const byPayday = Object.fromEntries(execution.map((ledger) => [ledger.payday, repriceLedger(ledger, values, block.mark)]));
        const average = Object.fromEntries(BASES.map((name) => [name, mean(Object.values(byPayday).map((row) => row[name]))]));
        const executionKey = createHash("sha256").update(JSON.stringify([block.mark,
          execution.map(({ payday, principal, fills }) => ({ payday, principal, fills }))])).digest("hex");
        return [bp, { meanEdgePercent: average, attributionPoints: decompose(average), byPayday, executionKey }];
      })) }];
  });
  return { scope: "retrospective_shallow_threshold_identical_fills_valuation_only", from: aligned[0].date,
    through: aligned.at(-1).date, carriedCurrencyMarks: fx.carriedMarks, maxCurrencyAgeDays: fx.oldestAge,
    comparisons };
}

module.exports = { auditShallowBasis, repriceLedger };
