const { annotatePriorVxn } = require("./top-up-vxn-short");
const { releaseMatrix } = require("./top-up-normalized-one-day-ceiling");

const HIGH_PERCENTILE = 90;
const LAGS = [1, 3, 5];

function vxnRankMap(rows, market, vxn, from, through) {
  return new Map(annotatePriorVxn(rows.map(({ date, priorCloseDate }) => ({ from: date, priorCloseDate })), market,
    vxn.observations, { from, through, vxnNonSessionDates: vxn.nonSessionDates }).map(({ from: date, ranks }) => [date, ranks]));
}

function auditVxnShortSpan(plan, byDate, protocol) {
  if (!plan.length) return null;
  const decisions = plan.filter(({ deposit }) => deposit).map(({ date }) => {
    const ranks = byDate.get(date);
    if (!ranks) throw new Error("Missing coverage annotation for funded date " + date);
    return { date, covered: ranks.every((rank) => rank !== null), ranks };
  });
  const matrix = releaseMatrix(plan, decisions, protocol, LAGS.at(-1));
  if (matrix.failure) return matrix.failure;
  const { lots, score, principalCents, mark } = matrix;
  const compare = (lag, mode) => {
    const lags = decisions.map(({ covered, ranks }) => covered && ranks[mode] >= HIGH_PERCENTILE ? lag : 0);
    const active = lags.flatMap((releaseLag, i) => releaseLag ? [i] : []);
    const boundLags = lots.map(({ values }, i) => !lags[i] ? 0 : values.slice(0, lag + 1).reduce((best, value, j) =>
      value > values[best] ? j : best, 0));
    const omissions = active.map((omitted) => score(lags.map((value, i) => i === omitted ? 0 : value)).edgeVsEarliestPercent);
    return { ...score(lags), triggerDates: active.map((i) => decisions[i].date),
      triggerDatesCeilingPercent: score(boundLags).edgeVsEarliestPercent,
      omitOneRangePercent: omissions.length ? [Math.min(...omissions), Math.max(...omissions)] : null };
  };
  return { status: "priced", scope: "historical_publication_lag_proxy_not_for_execution", highPercentile: HIGH_PERCENTILE,
    lots: lots.length, principalCents, mark, coveredLots: decisions.filter(({ covered }) => covered).length,
    spans: LAGS.map((lag) => ({ lag, fixed: score(lots.map(() => lag)), conservativeLag1: compare(lag, 0), sensitivityLag0: compare(lag, 1) })) };
}

module.exports = { auditVxnShortSpan, vxnRankMap };
