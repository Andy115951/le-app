const { fundingSchedule } = require("./top-up-local-reset-review");
const { firstPullbackLag, priorDrawdowns, WAIT, SETTLEMENT } = require("./top-up-pullback-ladder");

const LAGS = [0, 1, 2, 3, 5, 10, WAIT], PREMIUM = 10, EPS = 1e-9;
const mean = (values) => values.reduce((sum, n) => sum + n, 0) / values.length;

function buildNearHighPanel({ market, navs, from, through, payday, thresholdBps }) {
  const rows = navs[0];
  if (!rows?.length || navs.some((series) => series.length !== rows.length ||
      series.some(({ date, nav }, i) => date !== rows[i].date || !Number.isFinite(nav) || nav <= 0))) {
    throw new Error("All valuations must match the same positive NAV and dealing-date panel");
  }
  const depths = priorDrawdowns(rows, market);
  const dates = fundingSchedule(rows, from, through, String(payday)).map(({ index, nominal }) => ({
    index, nominal, originalLag: firstPullbackLag(depths, index, thresholdBps / 100)
  }));
  if (!dates.length) throw new Error("Need a mature fixed-payday sample");
  const mark = rows[dates.at(-1).index + WAIT + SETTLEMENT].date;
  const model = (candidate) => ({
    delayedLots: dates.filter((row) => candidate(row) > 0).length,
    valuations: navs.map((series) => {
      let base = 0, diff = 0, moved = 0;
      let bestWait = 0, bestWaitNet = 0, winningWaits = 0;
      for (const row of dates) {
        const lag = candidate(row);
        const full = 1 / series[row.index].nav;
        base += full;
        if (!lag) continue;
        const tail = 0.5 / series[row.index + lag].nav;
        const gain = tail - 0.5 * full;
        diff += gain;
        moved += tail;
        bestWait = Math.max(bestWait, gain);
        bestWaitNet = Math.max(bestWaitNet, gain - tail * PREMIUM / (10000 + PREMIUM));
        winningWaits += Number(gain > EPS);
      }
      const net = diff - moved * PREMIUM / (10000 + PREMIUM);
      return { grossPercent: 100 * diff / base, netAt10BpsPercent: 100 * net / base, winningWaits,
        grossAfterBestWaitCancelledPercent: 100 * (diff - bestWait) / base,
        netAfterBestWaitCancelledPercent: 100 * (net - bestWaitNet) / base };
    })
  });
  const fixed = (select) => Object.fromEntries(LAGS.map((lag) => [lag, model((row) => select(row, lag))]));
  return { from, through, mark, fundingMonths: dates.map(({ nominal }) => nominal.slice(0, 7)),
    nearHighLots: dates.filter(({ originalLag }) => originalLag > 0).length,
    pullback: model(({ originalLag }) => originalLag),
    alwaysFixed: fixed((_, lag) => lag),
    nearHighFixed: fixed(({ originalLag }, lag) => originalLag > 0 ? lag : 0) };
}

function selectLag(candidates) {
  const found = [...LAGS].reduce((best, lag) => {
    const strategy = candidates[lag];
    const edges = strategy.valuations.map(({ grossPercent }) => grossPercent);
    const weakestPercent = Math.min(...edges);
    return weakestPercent > best.weakestPercent + EPS ? { lag, weakestPercent, meanPercent: mean(edges) } : best;
  }, { lag: 0, weakestPercent: 0, meanPercent: 0 });
  return found;
}

function compareNearHighPanels(train, test, funds) {
  if (train.mark >= test.from) throw new Error("Training must settle before any test funding");
  const gated = selectLag(train.nearHighFixed), always = selectLag(train.alwaysFixed);
  const paired = (policy) => ({ delayedLots: policy.delayedLots,
    funds: Object.fromEntries(funds.map((fund, i) => [fund, policy.valuations[i]])) });
  return { training: { from: train.from, mark: train.mark, months: train.fundingMonths.length, gated, always },
    evaluation: { from: test.from, mark: test.mark, months: test.fundingMonths.length, nearHighLots: test.nearHighLots,
      gated: paired(test.nearHighFixed[gated.lag]), always: paired(test.alwaysFixed[always.lag]),
      sameLagRegardlessOfDepth: paired(test.alwaysFixed[gated.lag]), originalPullback: paired(test.pullback) } };
}

module.exports = { buildNearHighPanel, compareNearHighPanels, selectLag };
