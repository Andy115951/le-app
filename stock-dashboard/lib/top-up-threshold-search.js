const { createHash } = require("node:crypto");
const { isDate } = require("./drawdown-vxn-study");
const { fundingSchedule } = require("./top-up-local-reset-review");
const { fillTrace } = require("./top-up-burst-study");
const { priorDrawdowns, firstPullbackLag, WAIT, SETTLEMENT } = require("./top-up-pullback-ladder");

const MAX_BP = 2000, PRICE_EPS = 1e-9, EDGE_EPS = 1e-9, PAYDAYS = [1, 14, 28];
const TRAIN_MIN = 48, TEST_MIN = 12, MODEL = { reservePercent: 50, purchaseFeeBps: 0 };
const mean = (xs) => xs.length ? xs.reduce((sum, x) => sum + x, 0) / xs.length : null;

function rotations(lags) {
  const seen = new Set([lags.join(",")]);
  return lags.slice(1).flatMap((_, i) => {
    const offset = i + 1;
    const moved = [...lags.slice(offset), ...lags.slice(0, offset)];
    const key = moved.join(",");
    if (seen.has(key)) return [];
    seen.add(key);
    return [moved];
  });
}

function changedThresholds(depths, arrivals, max = MAX_BP) {
  const changes = new Set([0]);
  for (const first of arrivals) {
    let high = -1;
    for (let i = first; i < first + WAIT; i++) {
      if (!Number.isFinite(depths[i])) throw new Error("Every candidate needs the full historical lookback");
      let k = Math.min(max, Math.floor((depths[i] + PRICE_EPS) * 100));
      while (k > 0 && depths[i] < k / 100 - PRICE_EPS) k--;
      while (k < max && depths[i] >= (k + 1) / 100 - PRICE_EPS) k++;
      if (k <= high) continue;
      high = k;
      if (k === max) break;
      changes.add(k + 1);
    }
  }
  return [...changes].sort((a, b) => a - b);
}

function prepareBlock(rows, depths, from, through, lot, fundingThrough = through, paydays = PAYDAYS) {
  if (!paydays.length || paydays.some((day, i) => !Number.isInteger(day) || day < 1 || day > 28 || (i && day <= paydays[i - 1]))) {
    throw new Error("Supply ordered unique nominal paydays from 1 through 28");
  }
  const plans = paydays.map((day) => fundingSchedule(rows, from, through, String(day).padStart(2, "0"))
    .filter(({ nominal }) => nominal <= fundingThrough));
  const otherMonths = plans.slice(1).map((list) => new Set(list.map(({ nominal }) => nominal.slice(0, 7))));
  const common = new Set(plans[0].map(({ nominal }) => nominal.slice(0, 7)).filter((month) => otherMonths.every((set) => set.has(month))));
  const builds = plans.map((list) => list.filter(({ nominal }) => common.has(nominal.slice(0, 7))).map(({ index }) => index));
  if (!common.size) return { from, through, months: 0 };
  const last = Math.max(...builds.map((dates) => dates.at(-1))) + WAIT + SETTLEMENT;
  const lanes = builds.map((dates) => {
    const first = dates[0], set = new Set(dates);
    const plan = rows.slice(first, last + 1).map((row, i) => ({ ...row, i, deposit: set.has(first + i) }));
    return { dates, plan, base: fillTrace(plan, lot, MODEL) };
  });
  const principal = common.size * lot;
  const thresholdWaits = (bp) => lanes.map(({ dates }) =>
    dates.map((i) => bp === 0 ? 0 : firstPullbackLag(depths, i, bp / 100)));
  const trace = (i, waits) => fillTrace(lanes[i].plan, lot, MODEL, waits);
  const compare = (i, result) => result.invested === principal && lanes[i].base.invested === principal
    ? 100 * (result.markedFundCents / lanes[i].base.markedFundCents - 1) : null;
  const edgeByLane = (waits) => waits.map((lags, i) => compare(i, trace(i, lags)));
  const price = (thresholdBp, audit = false) => {
    const waits = thresholdWaits(thresholdBp);
    const traces = waits.map((lags, i) => trace(i, lags));
    const edges = traces.map((result, i) => compare(i, result));
    if (!edges.every(Number.isFinite)) return null;
    const fillKey = audit ? createHash("sha256").update(JSON.stringify(traces.map(({ amounts }) => amounts))).digest("hex") : undefined;
    return { thresholdBp, meanEdgePercent: mean(edges), worstPhaseEdgePercent: Math.min(...edges),
      meanPlannedTailWaitDays: mean(waits.map(mean)),
      phaseEdges: Object.fromEntries(paydays.map((day, i) => [day, edges[i]])), ...(audit ? { fillKey } : {}) };
  };
  const fixed = (lag) => {
    const edges = edgeByLane(builds.map((arrivals) => arrivals.map(() => lag)));
    return edges.every(Number.isFinite) ? { lag, meanEdgePercent: mean(edges), worstPhaseEdgePercent: Math.min(...edges) } : null;
  };
  const policyWaits = (lagAt) => {
    const waits = builds.map((arrivals) => arrivals.map(lagAt));
    if (waits.flat().some((lag) => !Number.isInteger(lag) || lag < 0 || lag > WAIT)) {
      throw new Error("An arrival policy must return a valid dealing-day lag");
    }
    return waits;
  };
  const scoreArrivalPolicy = (lagAt) => {
    const edges = edgeByLane(policyWaits(lagAt));
    return edges.every(Number.isFinite) ? { meanEdgePercent: mean(edges),
      phaseEdges: Object.fromEntries(paydays.map((day, i) => [day, edges[i]])) } : null;
  };
  const cashDays = (i, result) => {
    let cash = 0, exposure = 0;
    for (const [j, { deposit }] of lanes[i].plan.entries()) {
      cash += (deposit ? lot : 0) - result.amounts[j];
      if (cash < 0) throw new Error("Unfunded cash day");
      if (j + 1 < lanes[i].plan.length) exposure += cash;
    }
    if (cash !== principal - result.invested) throw new Error("Unreconciled cash days");
    return exposure / principal;
  };
  const controls = (bp, chosenFixedLag) => {
    const waits = thresholdWaits(bp);
    const active = price(bp);
    if (!active) return null;
    const fixedLags = [0, 1, 2, 3].map(fixed);
    const afterRemovingMonth = [...common].flatMap((month, j) => {
      if (!waits.some((lags) => lags[j])) return [];
      const edges = edgeByLane(waits.map((lags) => lags.map((lag, k) => k === j ? 0 : lag)));
      return [{ month, meanEdgePercent: edges.every(Number.isFinite) ? mean(edges) : null }];
    });
    const weakestOmission = afterRemovingMonth.every(({ meanEdgePercent }) => Number.isFinite(meanEdgePercent))
      ? afterRemovingMonth.reduce((worst, item) => !worst || item.meanEdgePercent < worst.meanEdgePercent ? item : worst, null)
      : null;
    // Move realized waits to other funding months without changing their distribution.
    const rotated = waits.map((lags, i) => {
      const observedCashDays = cashDays(i, trace(i, lags));
      const blind = rotations(lags).map((plan) => trace(i, plan));
      const priced = blind.map((r) => compare(i, r));
      if (!priced.length || !priced.every(Number.isFinite)) return null;
      return { count: priced.length, versusRotatedMeanPoints: active.phaseEdges[paydays[i]] - mean(priced),
        largestCashDaysMismatch: Math.max(...blind.map((r) => Math.abs(cashDays(i, r) - observedCashDays))) };
    });
    const trainedFixed = Number.isInteger(chosenFixedLag) ? fixedLags[chosenFixedLag] : null;
    return {
      fixedLags, trainedFixed,
      versusTrainedFixedPoints: trainedFixed ? active.meanEdgePercent - trainedFixed.meanEdgePercent : null,
      versusRotatedMeanPoints: rotated.every(Boolean) ? mean(rotated.map(({ versusRotatedMeanPoints }) => versusRotatedMeanPoints)) : null,
      rotationByPhase: Object.fromEntries(paydays.map((day, i) => [day, rotated[i]])),
      testedSingleFundingMonthCancellations: afterRemovingMonth.length, weakestOmission
    };
  };
  const candidates = () => changedThresholds(depths, builds.flat());
  const earliestValues = () => Object.fromEntries(lanes.map(({ base }, i) =>
    [paydays[i], base.invested === principal ? base.markedFundCents : null]));
  const ledgers = (waits) => waits.map((lags, i) => {
    const { plan, base } = lanes[i], priced = trace(i, lags);
    if (base.invested !== principal || priced.invested !== principal) return null;
    const fills = plan.flatMap(({ date }, j) => base.amounts[j] || priced.amounts[j]
      ? [{ date, earliestCents: base.amounts[j], candidateCents: priced.amounts[j] }] : []);
    return { payday: paydays[i], principal, fills, fundEdgePercent: compare(i, priced) };
  });
  return { from, through, months: common.size, fundingMonths: [...common], mark: rows[last].date, price: (bp) => price(bp), fixed, controls, candidates,
    earliestValues, executionLedger: (bp) => ledgers(thresholdWaits(bp)), executionLedgerForPolicy: (lagAt) => ledgers(policyWaits(lagAt)), scoreArrivalPolicy,
    select: () => {
      const grid = candidates();
      const seen = new Set();
      let average = null, robust = null;
      for (const threshold of grid) {
        const result = price(threshold, true);
        if (!result || seen.has(result.fillKey)) continue;
        const { fillKey, ...point } = result;
        seen.add(fillKey);
        if (average === null || point.meanEdgePercent > average.meanEdgePercent + EDGE_EPS) average = point;
        if (robust === null || point.worstPhaseEdgePercent > robust.worstPhaseEdgePercent + EDGE_EPS) robust = point;
      }
      return { distinctFilledSchedules: seen.size, potentiallyDifferentPlannedSchedules: grid.length,
        bestMean: average, bestWorstPhase: robust };
    } };
}

function makeBlocks({ rows, market, from, lot }) {
  const checked = (series) => Array.isArray(series) && series.length && series.every(({ date }, i) =>
    isDate(date) && (!i || date > series[i - 1].date));
  if (!isDate(from) || !checked(market) || !checked(rows) || market.filter(({ date }) => date < from).length < 252 ||
      market.some(({ adjustedClose }) => !Number.isFinite(adjustedClose) || adjustedClose <= 0) ||
      rows.some(({ date, nav, headroom, minOrderCents }) => date < from || date > market.at(-1).date || !(Number.isFinite(nav) && nav > 0) ||
        !(headroom === Infinity || Number.isSafeInteger(headroom) && headroom >= 0) || !Number.isSafeInteger(minOrderCents) || minOrderCents < 1)) {
    throw new Error("Require checked historical dealing sessions and prior closes");
  }
  const depths = priorDrawdowns(rows, market), stop = rows.at(-1).date;
  const year = Number(from.slice(0, 4));
  const blocks = [];
  for (let n = year - year % 5; `${n}-01-01` <= stop; n += 5) {
    const start = `${n}-01-01`, through = `${n + 4}-12-31`;
    blocks.push(prepareBlock(rows, depths, start > from ? start : from, through < stop ? through : stop, lot));
  }
  return blocks;
}

function scoreOnLater(train, test, selected, includeControls = false) {
  if (!train.mark || train.mark >= test.from) throw new Error("Training settlement must end before the test starts");
  const control = (key, metric) => {
    if (!selected[key]) return null;
    const fixed = [0, 1, 2, 3].map((lag) => train.fixed(lag)).filter(Boolean);
    const trainedFixed = fixed.reduce((best, row) => !best || row[metric] > best[metric] + EDGE_EPS ? row : best, null);
    return test.controls(selected[key].thresholdBp, trainedFixed?.lag);
  };
  return { trainFrom: train.from, trainMark: train.mark, testFrom: test.from, testMark: test.mark,
    trainMonths: train.months, testMonths: test.months, selected,
    actual: { bestMean: selected.bestMean ? test.price(selected.bestMean.thresholdBp) : null,
      bestWorstPhase: selected.bestWorstPhase ? test.price(selected.bestWorstPhase.thresholdBp) : null },
    ...(includeControls ? { controls: { bestMean: control("bestMean", "meanEdgePercent"),
      bestWorstPhase: control("bestWorstPhase", "worstPhaseEdgePercent") } } : {}),
    fixed: { wait75: test.price(750), wait10: test.price(1000) } };
}

function describe(transfers, key, bucket = "actual") {
  const points = transfers.map((row) => row[bucket][key]).filter(Boolean);
  return { priced: points.length, choseImmediate: points.filter(({ thresholdBp }) => !thresholdBp).length,
    allPhasesAhead: points.filter(({ worstPhaseEdgePercent }) => worstPhaseEdgePercent > EDGE_EPS).length,
    meanAcrossHeldOutPeriodsPercent: mean(points.map(({ meanEdgePercent }) => meanEdgePercent)),
    meanWorstPhasePercent: mean(points.map(({ worstPhaseEdgePercent }) => worstPhaseEdgePercent)) };
}

function auditThresholdSearch({ market, usd, cathay, southern, fromUsd, fromCathay, fromSouthern, includeControls = false }) {
  const lot = 4000;
  const usdBlocks = makeBlocks({ market, rows: usd, from: fromUsd, lot });
  const cathayBlocks = makeBlocks({ market, rows: cathay, from: fromCathay, lot });
  const southernBlocks = makeBlocks({ market, rows: southern, from: fromSouthern, lot });
  const check = (blocks) => {
    const transfers = blocks.slice(1).flatMap((test, i) => {
      const train = blocks[i];
      return train.months < TRAIN_MIN || test.months < TEST_MIN ? [] : [scoreOnLater(train, test, train.select(), includeControls)];
    });
    return { transfers, summary: { bestMean: describe(transfers, "bestMean"), bestWorstPhase: describe(transfers, "bestWorstPhase"),
      fixed75: describe(transfers, "wait75", "fixed"), fixed10: describe(transfers, "wait10", "fixed") } };
  };
  const transferFromCathay = southernBlocks.flatMap((test) => {
    const train = cathayBlocks.find(({ through }) => through === `${Number(test.from.slice(0, 4)) - 1}-12-31`);
    return train?.months >= TRAIN_MIN && test.months >= TEST_MIN ? [scoreOnLater(train, test, train.select(), includeControls)] : [];
  });
  return { scope: "historical_chronological_threshold_search_no_new_budget_no_rule_changes",
    thresholdGridBps: { minimum: 0, maximum: MAX_BP, step: 1 }, minTrainingMonths: TRAIN_MIN, minTestMonths: TEST_MIN,
    usd: check(usdBlocks), cathay: check(cathayBlocks), southernFrozenTransfer: transferFromCathay };
}

module.exports = { auditThresholdSearch, changedThresholds, makeBlocks, prepareBlock, scoreOnLater, rotations };
