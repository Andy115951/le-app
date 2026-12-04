const { fillTrace } = require("./top-up-burst-study");
const { netEdge } = require("./top-up-joint-friction");

const PREMIUM_BPS = 10, INITIAL_MISS = 0.25, EPS = 1e-8;

function scoreWaitExchanges(plan, lot, protocol, lags) {
  if (plan.filter(({ deposit }) => deposit).length !== lags.length) throw new Error("Need one wait per funded month");
  const principal = lot * lags.length;
  const base = fillTrace(plan, lot, protocol);
  const mark = plan.at(-1).nav;
  const baseline = base.markedFundCents / mark;
  const assess = (schedule) => {
    const fill = fillTrace(plan, lot, protocol, schedule);
    if (base.invested !== principal || fill.invested !== principal) return null;
    let centDays = 0, movedUnits = 0;
    for (const [i, amount] of fill.amounts.entries()) {
      centDays += i * amount;
      if (amount > base.amounts[i]) movedUnits += (amount - base.amounts[i]) / plan[i].nav;
    }
    return { centDays, netPercent: netEdge(100 * (fill.markedFundCents / base.markedFundCents - 1),
      movedUnits / (baseline * (1 + protocol.purchaseFeeBps / 10000)), 0, PREMIUM_BPS, 0) };
  };
  const actual = assess(lags);
  const profile = () => ({ matched: 0, equalCashDays: 0, sum: 0, best: null, cashDaysSum: 0, cashDaysBest: null });
  const groups = { all: profile(), moveWait: profile(), swapDurations: profile() };
  let requested = 0, unpriced = 0;
  for (const [i, lag] of lags.entries()) for (let j = i + 1; j < lags.length; j++) {
    if (lag === lags[j]) continue;
    requested++;
    const swapped = lags.slice();
    [swapped[i], swapped[j]] = [lags[j], lag];
    const other = actual && assess(swapped);
    if (!other) { unpriced++; continue; }
    for (const acc of [groups.all, groups[lag && lags[j] ? "swapDurations" : "moveWait"]]) {
      acc.matched++;
      acc.sum += other.netPercent;
      acc.best = acc.best === null ? other.netPercent : Math.max(acc.best, other.netPercent);
      // Access dates and principal are fixed, so matching weighted fill dates also matches cash queue time.
      if (other.centDays === actual.centDays) {
        acc.equalCashDays++;
        acc.cashDaysSum += other.netPercent;
        acc.cashDaysBest = acc.cashDaysBest === null ? other.netPercent : Math.max(acc.cashDaysBest, other.netPercent);
      }
    }
  }
  return { baseline, actualPercent: actual?.netPercent ?? null, requested, unpriced,
    groups: Object.fromEntries(Object.entries(groups).map(([key, acc]) => [key, {
      matched: acc.matched, best: acc.best,
      mean: acc.matched ? acc.sum / acc.matched : null, equalCashDays: acc.equalCashDays,
      equalCashDaysMean: acc.equalCashDays ? acc.cashDaysSum / acc.equalCashDays : null, equalCashDaysBest: acc.cashDaysBest
    }])) };
}

function summarizeWaitExchanges(paths, monthCount) {
  if (!Number.isInteger(monthCount) || monthCount < 1 || monthCount > 12 || paths.length !== 2 ** monthCount ||
      new Set(paths.map(({ mask }) => mask)).size !== paths.length ||
      paths.some(({ mask }) => !Number.isInteger(mask) || mask < 0 || mask >= paths.length)) {
    throw new Error("Need every exact initial access path for wait exchange");
  }
  const weights = paths.map(({ mask, baseline }) => {
    const missed = mask.toString(2).replace(/0/g, "").length;
    return baseline * INITIAL_MISS ** missed * (1 - INITIAL_MISS) ** (monthCount - missed);
  });
  const matchedAllPrincipal = paths.every(({ actualPercent, unpriced }) => actualPercent !== null && unpriced === 0);
  const families = { all: "mean", matchCashDays: "equalCashDaysMean", moveWait: "mean", swapDurations: "mean" };
  const sum = (rows, field) => rows.reduce((total, row) => total + row[field], 0);
  return { initialCutoffPaths: paths.length, modeledPremiumBps: PREMIUM_BPS, hypotheticalInitialMissProbability: INITIAL_MISS,
    requestedExchanges: sum(paths, "requested"), unpricedExchanges: sum(paths, "unpriced"),
    families: Object.fromEntries(Object.entries(families).map(([name, field]) => {
      const key = name === "matchCashDays" ? "all" : name;
      const rows = paths.flatMap(({ groups, actualPercent }, i) => Number.isFinite(groups[key][field]) ?
        [{ group: groups[key], control: groups[key][field], actualPercent, weight: weights[i] }] : []);
      const difference = ({ actualPercent, control }) => actualPercent - control;
      const best = ({ group }) => name === "matchCashDays" ? group.equalCashDaysBest : group.best;
      const score = (fn) => matchedAllPrincipal && rows.length ? rows.reduce((total, row) =>
        total + row.weight * fn(row), 0) / sum(rows, "weight") : null;
      return [name, { comparablePaths: rows.length, comparableExchanges: rows.reduce((total, { group }) =>
        total + (name === "matchCashDays" ? group.equalCashDays : group.matched), 0),
        signalBeatsMeanPaths: matchedAllPrincipal ? rows.filter((row) => difference(row) > EPS).length : null,
        signalBeatsEveryExchangePaths: matchedAllPrincipal ? rows.filter((row) => row.actualPercent > best(row) + EPS).length : null,
        conditionalSignalPercent: score(({ actualPercent }) => actualPercent),
        conditionalBlindMeanPercent: score(({ control }) => control),
        conditionalSignalMinusBlindMeanPoints: score(difference) }];
    })) };
}

module.exports = { scoreWaitExchanges, summarizeWaitExchanges };
