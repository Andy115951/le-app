const { fitPayoffs, estimatesForWait, bestWaitIndex } = require("./top-up-entry-payoff");
const { isDate } = require("./drawdown-vxn-study");
const { fillTrace } = require("./top-up-burst-study");
const { costExposure, netEdge } = require("./top-up-joint-friction");

const monthNumber = (date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));

function fitMonthlyConsensus(samples, lags) {
  const settled = samples.filter(({ date, mark }) => {
    if (!isDate(date) || !isDate(mark) || mark < date) throw new Error("A wait forecast needs an ordered settlement date");
    return date.slice(0, 4) === mark.slice(0, 4);
  });
  const years = [...new Set(settled.map(({ date }) => date.slice(0, 4)))];
  if (years.length < 4) throw new Error("Need at least four years for single-year omission");
  const all = fitPayoffs(settled, lags);
  const folds = years.map((year) => fitPayoffs(settled.filter(({ date }) => !date.startsWith(year)), lags));
  return { all, folds, years, settledLots: settled.length, removedCrossYearLots: samples.length - settled.length };
}

function consensusChoices(models, x, lags, margin = 0) {
  const forecasts = [models.all, ...models.folds].map((model) => estimatesForWait(model, x, false));
  const standard = bestWaitIndex(forecasts[0], margin);
  const unanimous = forecasts.every((values) => bestWaitIndex(values, margin) === standard);
  const weakest = lags.map((_, i) => Math.min(...forecasts.map((row) => row[i])));
  return { all: lags[standard], unanimous: unanimous ? lags[standard] : 0,
    maximin: lags[bestWaitIndex(weakest, margin)] };
}

function onePerTwelveMonths(receipts) {
  let seen = -Infinity, lastWait = -Infinity;
  return receipts.map(({ nominal, lag }) => {
    if (!isDate(nominal) || !Number.isInteger(lag) || lag < 0) throw new Error("Each sparse decision needs a dated monthly receipt and a valid lag");
    const month = monthNumber(nominal);
    if (month <= seen) throw new Error("Sparse budgeting requires distinct chronological funding months");
    seen = month;
    if (!lag || month - lastWait < 12) return 0;
    lastWait = month;
    return lag;
  });
}

function priceSparseFriction(plan, lot, protocol, lags, includeCancelOne = true, includeCancellationDetail = false) {
  const total = lags.length * lot;
  const earliest = fillTrace(plan, lot, protocol);
  const priced = (schedule) => {
    const actual = fillTrace(plan, lot, protocol, schedule);
    if (earliest.invested !== total || actual.invested !== total) return null;
    const costs = costExposure([plan.flatMap(({ date, nav }, i) => earliest.amounts[i] || actual.amounts[i] ?
      [{ date, nav, earliestCents: earliest.amounts[i], candidateCents: actual.amounts[i] }] : [])]);
    const grossPercent = 100 * (actual.markedFundCents / earliest.markedFundCents - 1);
    return { grossPercent, netAt10BpsPercent: netEdge(grossPercent, costs.movedUnits / costs.earliestUnits, 0, 10, 0) };
  };
  const full = priced(lags);
  if (!full || !includeCancelOne) return full;
  const omissions = lags.flatMap((lag, i) => lag ? [priced(lags.map((value, j) => j === i ? 0 : value))] : []);
  const matchedOmissions = omissions.every(Boolean);
  const edges = matchedOmissions ? omissions.map((row) => row.netAt10BpsPercent) : null;
  return { ...full, netAt10BpsWithoutBestWaitPercent: edges?.length ? Math.min(...edges) : null,
    ...(includeCancellationDetail ? { cancellationDetail: { baselineTerminalCents: earliest.markedFundCents,
      randomCancelEdgePercent: edges ? (edges.length ? edges.reduce((sum, value) => sum + value, 0) / edges.length :
        full.netAt10BpsPercent) : null,
      worstCancelEdgePercent: edges ? Math.min(full.netAt10BpsPercent, ...edges) : null } } : {}) };
}

module.exports = { fitMonthlyConsensus, consensusChoices, onePerTwelveMonths, priceSparseFriction };
