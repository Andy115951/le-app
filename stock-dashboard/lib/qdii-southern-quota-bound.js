const { prepareSouthernDealing, reserveModeledDca, CAPS, MINIMUMS } = require("./qdii-southern-minimum-study");
const { evaluateShadowHorizon } = require("./qdii-forward-shadow");
const { annotateLocalEntry, replaySingleRelease, summarizeEntryAttribution } = require("./qdii-southern-entry-attribution");
const { summarizeOneDayValue } = require("./top-up-one-day-value");

const percent = (value, base) => (value / base - 1) * 100;
const round = (v) => Number(v.toFixed(6)) + 0;
const mean = (xs) => xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length) : null;
const money = (v) => Number.isSafeInteger(v) && v >= 0;
const EPS = 1e-8;

function extremeUnits(days, totalCents, firstFloor = 0, direction = 1) {
  if (!Array.isArray(days) || !days.length || !money(totalCents) || totalCents > 100000 ||
      !money(firstFloor) || firstFloor > totalCents || ![1, -1].includes(direction) ||
      days.some(({ nav, netCapacityCents: cap, minOrderCents: min }) =>
        !Number.isFinite(nav) || nav <= 0 || !money(cap) || !money(min) || min === 0)) {
    throw new Error("Invalid bounded allocation input");
  }
  // dp[spent] holds the best signed units after processing the prior dealing day.
  let dp = new Float64Array(totalCents + 1).fill(-Infinity);
  dp[0] = 0;
  const deque = new Int32Array(totalCents + 1);
  const weights = new Float64Array(totalCents + 1);
  for (const [index, day] of days.entries()) {
    const cap = Math.min(totalCents, day.netCapacityCents);
    const floor = index === 0 ? firstFloor : 0;
    const min = Math.max(day.minOrderCents, floor);
    const next = floor ? new Float64Array(totalCents + 1).fill(-Infinity) : dp.slice();
    if (cap >= min) {
      let head = 0, tail = 0;
      const weight = direction / day.nav;
      for (let spent = min; spent <= totalCents; spent++) {
        const candidate = spent - min;
        while (head < tail && deque[head] < spent - cap) head++;
        if (Number.isFinite(dp[candidate])) {
          const value = dp[candidate] - candidate * weight;
          while (head < tail && weights[tail - 1] <= value) tail--;
          deque[tail] = candidate;
          weights[tail++] = value;
        }
        // A legal order adds [min, cap]; the best prior amount is a sliding maximum.
        if (head < tail) next[spent] = Math.max(next[spent], spent * weight + weights[head]);
      }
    }
    dp = next;
  }
  return Number.isFinite(dp[totalCents]) ? direction * dp[totalCents] : null;
}

function boundLot(days, principal, spent, referenceValue, purchaseFeeBps) {
  const fee = 1 + purchaseFeeBps / 10000;
  const terminal = (units) => units === null ? null : units * days.at(-1).nav / fee + principal - spent;
  const request = Math.min(days[0].netCapacityCents, principal);
  const earliestFirst = request >= days[0].minOrderCents ? request : 0;
  const floor = Math.min(earliestFirst, Math.floor(principal / 2));
  const best = terminal(extremeUnits(days, spent));
  const worst = terminal(extremeUnits(days, spent, 0, -1));
  const bestWithEarly = terminal(extremeUnits(days, spent, floor));
  const tol = EPS * Math.max(referenceValue, 1);
  if ([best, worst, bestWithEarly].some((x) => x === null) ||
      bestWithEarly + tol < referenceValue || best + tol < bestWithEarly || worst - tol > referenceValue) {
    throw new Error("The matched earliest fill must be feasible inside its exact bounds");
  }
  return { earliestInvestedCents: spent, earliestFirstCents: earliestFirst, constrainedFirstFloorCents: floor,
    bestEntryEdgePercent: round(Math.max(0, percent(best, referenceValue))),
    bestWithEarlyEdgePercent: round(Math.max(0, percent(bestWithEarly, referenceValue))),
    worstEntryEdgePercent: round(Math.min(0, percent(worst, referenceValue))) };
}

function summarize(windows) {
  return { windows: windows.length,
    earliestFullyInvestedWindows: windows.filter((r) => r.earliestInvestedCents === r.principalCents).length,
    meanPerfectEntryEdgePercent: mean(windows.map((r) => r.bestEntryEdgePercent)),
    meanPerfectWithEarlyEdgePercent: mean(windows.map((r) => r.bestWithEarlyEdgePercent)),
    meanWorstEntryEdgePercent: mean(windows.map((r) => r.worstEntryEdgePercent)),
    meanLocalDipEdgePercent: mean(windows.map((r) => r.localEdgePercent)),
    localDeploymentMatchedWindows: windows.filter((r) => r.localInvestedCents === r.earliestInvestedCents).length,
    perfectWithinHalfPercentWindows: windows.filter((r) => r.bestEntryEdgePercent <= 0.5).length,
    localOutperformedWindows: windows.filter((r) => r.localEdgePercent > EPS).length,
    oneDay: summarizeOneDayValue(windows.flatMap(({ matchedOneDay }) => matchedOneDay ? [matchedOneDay] : []),
      { equalLotWeight: true }),
    localEntryAttribution: summarizeEntryAttribution(windows) };
}

function selectDisjoint(windows) {
  let previousMark = "";
  return windows.filter(({ from, mark }) => {
    if (from <= previousMark) return false;
    previousMark = mark;
    return true;
  });
}

function buildSouthernQuotaBound(options) {
  const { rows, deposits } = prepareSouthernDealing(options);
  const { protocol, from, through } = options;
  const windows = deposits.flatMap((row) => {
    const end = rows[row.index + protocol.waitSessions];
    return end ? [{ from: row.date, mark: end.date, rows: rows.slice(row.index, end.index + 1) }] : [];
  });
  const scenarios = CAPS.flatMap((grossLimitCents) => MINIMUMS.map((minOrderCents) => {
    const values = windows.map((window) => {
      const priced = reserveModeledDca(window.rows, protocol.ordinaryCents, grossLimitCents, minOrderCents);
      const { outcomes } = evaluateShadowHorizon(priced, protocol, 1);
      const { earliest, localDip3 } = outcomes;
      const bounds = boundLot(priced, earliest.principalCents, earliest.investedCents, earliest.valueCents, protocol.purchaseFeeBps);
      const nextDay = replaySingleRelease(priced, 1, protocol);
      const matchedOneDay = earliest.investedCents === earliest.principalCents && nextDay.investedCents === earliest.investedCents ?
        { earliestValue: earliest.valueCents, nextDayValue: nextDay.valueCents } : null;
      return { from: window.from, mark: window.mark, principalCents: earliest.principalCents, ...bounds,
        localEdgePercent: round(percent(localDip3.valueCents, earliest.valueCents)),
        localInvestedCents: localDip3.investedCents, matchedOneDay, attribution: annotateLocalEntry(priced, outcomes, protocol) };
    });
    return { grossLimitCents, minOrderCents, rolling: summarize(values), disjoint: summarize(selectDisjoint(values)),
      secondStartDisjoint: summarize(selectDisjoint(values.slice(1))), windows: values };
  }));
  return { version: "southern-i-quota-ceiling-v1", scope: "non_deployable_hindsight_for_one_earmarked_lot", from, through,
    modeledOrdinaryCents: protocol.ordinaryCents, modeledExtraCents: protocol.budgetCents, waitSessions: protocol.waitSessions, scenarios };
}

module.exports = { buildSouthernQuotaBound, extremeUnits, boundLot };
