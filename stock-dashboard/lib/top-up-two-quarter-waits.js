const { fillTrace } = require("./top-up-burst-study");
const { priceTouchPaths } = require("./top-up-month-end-touch-cost");
const { earliestReceiptHeadroom } = require("./top-up-month-end-queue-gate");
const { sameVisitBudget } = require("./top-up-once-yearly-wait");
const { splitEligible } = require("./top-up-annual-reserve-sizing");

const WAIT = 5, FLAT = 10, MISS = 0.25, EPS = 1e-8;

function pickBestDistinctMonths(options, visits) {
  return options.map((row, index) => {
    const best = row.reduce((a, edge, i) => Number.isFinite(edge) && edge > a.edge + EPS ? { lag: i + 1, edge } : a,
      { lag: 0, edge: 0 });
    return { index, ...best };
  }).filter(({ lag }) => lag > 0).sort((a, b) => b.edge - a.edge || a.index - b.index).slice(0, visits);
}

function netAt(priced) {
  return priced ? priced.netPercent - priced.dates.newExtraFillDates.costSlopePointsPerCent * FLAT : null;
}

function scoreCashPath(plan, lot, protocol, signalAt) {
  const receipts = plan.flatMap((day, i) => day.deposit ? [i] : []), principal = lot * receipts.length;
  const earliest = fillTrace(plan, lot, protocol);
  if (earliest.invested !== principal || !(earliest.markedFundCents > 0)) return null;
  const allUnits = earliest.markedFundCents / plan.at(-1).nav;
  const headroom = earliestReceiptHeadroom(plan, lot), quarter = { ...protocol, reservePercent: 25 };
  const options = (reserve) => receipts.map((at, i) => {
    if (!splitEligible(headroom[i], lot, reserve.reservePercent)) return null;
    const next = receipts[i + 1] ?? plan.length;
    if (next - at <= WAIT) throw new Error("Annual waits must not overlap the next funded receipt");
    const lane = plan.slice(at, next).map((day, local) => ({ ...day, i: local }));
    const before = fillTrace(lane, lot, reserve);
    if (before.amounts.some((amount, j) => amount !== earliest.amounts[at + j]) || before.invested !== lot) {
      throw new Error("Isolated receipt does not reproduce the original purchase dates");
    }
    const scale = before.markedFundCents / lane.at(-1).nav / allUnits;
    return Array.from({ length: WAIT }, (_, j) => {
      const lags = [j + 1], after = fillTrace(lane, lot, reserve, lags);
      if (after.invested !== lot || !sameVisitBudget(before.amounts, after.amounts).compatible) return null;
      const net = netAt(priceTouchPaths(lane, lot, reserve, lags, false).planned);
      return Number.isFinite(net) ? net * scale : null;
    });
  });
  const halfOptions = options(protocol), quarterOptions = options(quarter);
  const halfBest = pickBestDistinctMonths(halfOptions.map((row) => row ?? []), 1);
  const quartersBest = pickBestDistinctMonths(quarterOptions.map((row) => row ?? []), 2);
  const sum = (visits) => visits.reduce((total, { edge }) => total + edge, 0);
  const fullReplay = (choice, reserve) => {
    const lags = receipts.map((_, i) => choice.find(({ index }) => index === i)?.lag ?? 0);
    return netAt(priceTouchPaths(plan, lot, reserve, lags, false).planned);
  };
  const agrees = (choice, reserve) => {
    const full = fullReplay(choice, reserve);
    return Number.isFinite(full) && Math.abs(full - sum(choice)) <= EPS;
  };
  if (!agrees(halfBest, protocol) || !agrees(quartersBest, quarter)) {
    throw new Error("The best separated offers must reproduce the shared queue");
  }
  const first = (values, maximum, condition) => {
    let edge = 0, used = 0;
    for (const [i, row] of values.entries()) {
      if (!row || !condition(plan[receipts[i]], i)) continue;
      if (!Number.isFinite(row[WAIT - 1])) return null;
      edge += row[WAIT - 1];
      if (++used === maximum) break;
    }
    return edge;
  };
  return { weight: earliest.markedFundCents, halfOracle: sum(halfBest), quarterOracle: sum(quartersBest),
    quarterOracleWaits: quartersBest.length, halfBlind: first(halfOptions, 1, () => true),
    quarterBlind: first(quarterOptions, 2, () => true), quarterSignal: first(quarterOptions, 2, signalAt) };
}

function startAnnualTwoQuarterAudit(months, lot, protocol, signals) {
  if (protocol.reservePercent !== 50 || !months.length || months.length > 12) throw new Error("Keep the original annual half-lot budget");
  const count = 2 ** months.length, paths = new Map();
  return {
    add(mask, plan) {
      if (!Number.isInteger(mask) || mask < 0 || mask >= count || paths.has(mask) ||
          plan.filter(({ deposit }) => deposit).length !== months.length) throw new Error("Keep all funded dates and cutoff paths");
      const row = scoreCashPath(plan, lot, protocol, (day, i) => signals.pick(day, months[i]).fittedPrice);
      const missed = mask.toString(2).replace(/0/g, "").length;
      paths.set(mask, row && { ...row, weight: row.weight * MISS ** missed * (1 - MISS) ** (months.length - missed) });
    },
    report() {
      if (paths.size !== count) throw new Error("Require all original cutoff paths");
      const settled = [...paths.values()].filter(Boolean), weight = settled.reduce((total, row) => total + row.weight, 0);
      const mean = (key) => settled.length === count && weight > 0 && settled.every((row) => Number.isFinite(row[key])) ?
        settled.reduce((total, row) => total + row.weight * row[key], 0) / weight : null;
      const [halfOracle, quarterOracle, halfBlind, quarterBlind, quarterSignal] =
        ["halfOracle", "quarterOracle", "halfBlind", "quarterBlind", "quarterSignal"].map(mean);
      return { paths: count, settledPaths: settled.length, oracleUsesTwoWaits: settled.filter(({ quarterOracleWaits }) => quarterOracleWaits === 2).length,
        halfOracle, quarterOracle, halfBlind, quarterBlind, quarterSignal,
        oracleIncrementPoints: Number.isFinite(quarterOracle) && Number.isFinite(halfOracle) ? quarterOracle - halfOracle : null,
        signalVsStrongerControlPoints: [quarterSignal, quarterBlind, halfBlind].every(Number.isFinite) ?
          quarterSignal - Math.max(0, quarterBlind, halfBlind) : null };
    }
  };
}

module.exports = { pickBestDistinctMonths, scoreCashPath, startAnnualTwoQuarterAudit };
