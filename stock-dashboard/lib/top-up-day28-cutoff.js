const { fundingSchedule } = require("./top-up-local-reset-review");
const { firstPullbackLag, priorDrawdowns, WAIT, SETTLEMENT } = require("./top-up-pullback-ladder");

const OFFSETS = [0, 1, 2], EPS = 1e-9;
const units = (nav, start, lag, movedBps = 0) => {
  const baseline = 1 / nav[start].nav;
  const cost = lag ? 1 + movedBps / 10_000 : 1;
  return { baseline, excess: 0.5 * (1 / (nav[start + lag].nav * cost) - baseline) };
};
const sum = (orders) => orders.reduce(({ baseline, excess }, row) =>
  ({ baseline: baseline + row.baseline, excess: excess + row.excess }), { baseline: 0, excess: 0 });
const ratio = ({ baseline, excess }) => 100 * excess / baseline;

function fewestAdverseMisses(onTime, latestChoices) {
  let remaining = sum(onTime).excess;
  if (remaining <= EPS) return 0;
  // Only the numerator determines the sign, so the most harmful misses can be sorted directly.
  const losses = onTime.map(({ excess }, i) => excess -
    Math.min(...latestChoices.map((alternative) => alternative[i].excess))).filter((loss) => loss > EPS).sort((a, b) => b - a);
  for (const [i, loss] of losses.entries()) {
    remaining -= loss;
    if (remaining <= EPS) return i + 1;
  }
  return null;
}

function firstDayMix(onTime, oneLate) {
  if (!onTime.length || onTime.length !== oneLate.length) throw new Error("Use matched fully priced monthly alternatives");
  const a = sum(onTime), b = sum(oneLate);
  // This is a ratio of expected units, not an average of separately compounded path returns.
  const mix = (share) => ratio({ baseline: a.baseline * (1 - share) + b.baseline * share,
    excess: a.excess * (1 - share) + b.excess * share });
  const root = a.excess / (a.excess - b.excess);
  const singleLate = onTime.map((_, i) => ratio({ baseline: a.baseline - onTime[i].baseline + oneLate[i].baseline,
    excess: a.excess - onTime[i].excess + oneLate[i].excess }));
  return { stress25Percent: mix(0.25), stress50Percent: mix(0.5),
    smallestSingleLatePercent: Math.min(...singleLate), singleLateBelowEarliest: singleLate.filter((value) => value < -EPS).length,
    zeroEdgeMissedShare: Number.isFinite(root) && root > 0 && root < 1 ? root : null,
    fewestAdverseOneDayMisses: fewestAdverseMisses(onTime, [oneLate]) };
}

function worstBudgetedArrivalEdge(onTime, alternatives, limit) {
  if (!onTime.length || !alternatives.length || !Number.isSafeInteger(limit) || limit < 0 ||
      alternatives.some((rows) => rows.length !== onTime.length)) throw new Error("Need matched dates and a nonnegative shift budget");
  const options = [onTime, ...alternatives].flat();
  if (options.some(({ baseline, excess }) => !Number.isFinite(baseline) || baseline <= 0 || !Number.isFinite(excess))) {
    throw new Error("Need finite extra units and positive baseline units");
  }
  if (limit === 0) return ratio(sum(onTime));
  const edges = options.map(({ baseline, excess }) => excess / baseline);
  let lo = Math.min(...edges), hi = Math.max(...edges);
  for (let step = 0; step < 55; step++) {
    const trial = (lo + hi) / 2;
    const net = ({ baseline, excess }) => excess - trial * baseline;
    const base = onTime.map(net);
    // Each shifted month may replace only its own matched numerator and denominator.
    const reductions = base.map((v, i) => Math.max(0, v - Math.min(...alternatives.map((rows) => net(rows[i])))))
      .sort((a, b) => b - a).slice(0, limit);
    const minimum = base.reduce((a, b) => a + b, 0) - reductions.reduce((a, b) => a + b, 0);
    if (minimum >= 0) lo = trial;
    else hi = trial;
  }
  return 100 * (lo + hi) / 2;
}

function auditDay28ArrivalSpread({ market, navs, from, through, payday, thresholdBps }) {
  const rows = navs[0], offsets = [-2, -1, 0, 1, 2];
  if (!rows?.length || navs.some((nav) => nav.length !== rows.length || nav.some(({ date }, i) => date !== rows[i].date))) {
    throw new Error("The arrival spread needs the same dealing dates across all valuations");
  }
  const maturities = fundingSchedule(rows, from, through, String(payday)).filter(({ index }) =>
    rows[index - 2]?.date >= from && rows[index + 2 + WAIT + SETTLEMENT]?.date <= through);
  if (!maturities.length) throw new Error("Need commonly settled months for all arrival offsets");
  const depths = priorDrawdowns(rows, market);
  const byOffset = new Map(offsets.map((offset) => [offset, maturities.map(({ index }) => {
    const start = index + offset;
    return { start, lag: firstPullbackLag(depths, start, thresholdBps / 100) };
  })]));
  return { fundingMonths: maturities.map(({ nominal }) => nominal.slice(0, 7)),
    mark: rows[maturities.at(-1).index + 2 + WAIT + SETTLEMENT].date,
    byFund: navs.map((nav) => Object.fromEntries([0, 10].map((bps) => {
      const orders = new Map(offsets.map((offset) => [offset, byOffset.get(offset).map(({ start, lag }) => units(nav, start, lag, bps))]));
      const onTime = orders.get(0);
      const stress = (maxOffset) => {
        const alternatives = offsets.filter((d) => d !== 0 && Math.abs(d) <= maxOffset).map((d) => orders.get(d));
        return { fewestShiftsToErase: fewestAdverseMisses(onTime, alternatives), worstByMaxMonths: Object.fromEntries(
          [1, 2, 4].map((count) => [count, worstBudgetedArrivalEdge(onTime, alternatives, count)])) };
      };
      return [bps, { steady: Object.fromEntries(offsets.map((offset) => [offset, ratio(sum(orders.get(offset)))])),
        oneDay: stress(1), twoDays: stress(2) }];
    }))) };
}

function auditDay28Cutoff({ market, navs, from, through, payday, thresholdBps }) {
  const rows = navs[0], lastOffset = OFFSETS.at(-1);
  if (navs.some((nav) => nav.length !== rows.length || nav.some(({ date }, i) => date !== rows[i].date))) {
    throw new Error("The cutoff test needs the same dealing dates across all valuations");
  }
  const maturities = fundingSchedule(rows, from, through, String(payday))
    .filter(({ index }) => rows[index + lastOffset + WAIT + SETTLEMENT]?.date <= through);
  if (!maturities.length) throw new Error("Need a common maturity after all possible access offsets");
  const fundingMonths = maturities.map(({ nominal }) => nominal.slice(0, 7));
  const mark = rows[maturities.at(-1).index + lastOffset + WAIT + SETTLEMENT].date;
  const depths = priorDrawdowns(rows, market);
  const decisions = OFFSETS.map((offset) => maturities.map(({ index }) => ({
    start: index + offset, lag: firstPullbackLag(depths, index + offset, thresholdBps / 100)
  })));
  const byFund = navs.map((nav) => {
    const orders = decisions.map((schedule) => schedule.map(({ start, lag }) => units(nav, start, lag)));
    const baseline = orders.map((scenario) => sum(scenario).baseline);
    return { steady: orders.map((scenario, i) => ({
      missedDealingDays: OFFSETS[i],
      edgeVsSameAccessEarliestPercent: ratio(sum(scenario)),
      earliestVsOnTimeEarliestPercent: 100 * (baseline[i] / baseline[0] - 1),
      delayedTailLots: decisions[i].filter(({ lag }) => lag > 0).length
    })), mixedAccess: { ...firstDayMix(...orders.slice(0, 2)),
      fewestAdverseMissesOfUpToTwoDays: fewestAdverseMisses(orders[0], orders.slice(1)) } };
  });
  return { fundingMonths, mark, byFund };
}

module.exports = { auditDay28Cutoff, auditDay28ArrivalSpread, firstDayMix, fewestAdverseMisses, worstBudgetedArrivalEdge };
