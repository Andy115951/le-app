const { makeBlocks } = require("./top-up-threshold-search");

const RETURN_WINDOW = 20, RANK_WINDOW = 252, MIN_STATE_MONTHS = 6, EPS = 1e-9;
const LAGS = [0, 1, 3, 5], STATES = [0, 1, 2];
const mean = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

function priorVolatilityStates(rows, market) {
  const variance = market.map((_, i) => {
    if (i < RETURN_WINDOW) return null;
    let total = 0;
    for (let j = i + 1 - RETURN_WINDOW; j <= i; j++) {
      total += Math.log(market[j].adjustedClose / market[j - 1].adjustedClose) ** 2;
    }
    return total / RETURN_WINDOW;
  });
  const states = variance.map((value, i) => {
    if (i < RETURN_WINDOW + RANK_WINDOW) return null;
    const rank = variance.slice(i - RANK_WINDOW, i).reduce((n, past) => n + (past < value ? 1 : past === value ? 0.5 : 0), 0) / RANK_WINDOW;
    return rank < 0.2 ? 0 : rank >= 0.8 ? 2 : 1;
  });
  let known = -1;
  return rows.map(({ date }) => {
    while (market[known + 1]?.date < date) known++;
    return states[known] ?? null;
  });
}

function scorePolicy(block, states, byState) {
  const arrivalsByLane = new Map();
  const raw = block.scoreArrivalPolicy((index, j, lane) => {
    const state = states[index];
    if (state === null || state === undefined) throw new Error("All funded dates need a trailing volatility rank");
    if (!arrivalsByLane.has(lane)) arrivalsByLane.set(lane, [0, 0, 0]);
    arrivalsByLane.get(lane)[state]++;
    return byState[state];
  });
  if (!raw) return null;
  return { ...raw, byState, counts: [...arrivalsByLane.values()], weakestPhase: Math.min(...Object.values(raw.phaseEdges)) };
}

function compareVolatilityBlocks(train, test) {
  if (train.block.months < 48 || test.block.months < 12) return null;
  if (!train.block.mark || train.block.mark >= test.block.from) throw new Error("Training must settle before testing");
  const fit = (lags) => scorePolicy(train.block, train.states, lags);
  const evaluate = (lags) => scorePolicy(test.block, test.states, lags);
  const pooled = LAGS.map((lag) => fit(STATES.map(() => lag)));
  if (!pooled[0]) return { status: "unmatched_earliest", testFrom: test.block.from };
  const supported = STATES.map((state) => pooled[0].counts.every((lane) => lane[state] >= MIN_STATE_MONTHS));
  const pick = (rows, initial, key) => rows.reduce((best, row) => row && row[key] > best[key] + EPS ? row : best, initial);
  const choose = (key) => {
    const fixed = pick(pooled, pooled[0], key), fixedLag = fixed.byState[0];
    const options = supported.map((yes) => yes ? LAGS : [fixedLag]);
    const combinations = options[0].flatMap((lo) => options[1].flatMap((mid) => options[2].map((hi) => [lo, mid, hi])));
    const fitted = pick(combinations.map(fit), fixed, key);
    const conditional = evaluate(fitted.byState), unconditional = evaluate(fixed.byState);
    const aheadOfUnconditional = conditional && unconditional && Object.keys(conditional.phaseEdges).every((day) =>
      conditional.phaseEdges[day] > unconditional.phaseEdges[day] + EPS);
    return { fixed, fitted, conditional, unconditional, aheadOfUnconditional: !!aheadOfUnconditional };
  };
  return { status: "scored", trainFrom: train.block.from, trainMark: train.block.mark, testFrom: test.block.from,
    testMark: test.block.mark, testMonths: test.block.months, supported,
    average: choose("meanEdgePercent"), weakest: choose("weakestPhase") };
}

function report(windows) {
  return { windows, summary: Object.fromEntries(["average", "weakest"].map((key) => {
    const scored = windows.filter(({ status }) => status === "scored").map((row) => row[key]);
    const matched = scored.filter(({ conditional, unconditional }) => conditional && unconditional);
    return [key, { matched: matched.length, meanPercent: mean(matched.map(({ conditional }) => conditional.meanEdgePercent)),
      meanFixedPercent: mean(matched.map(({ unconditional }) => unconditional.meanEdgePercent)),
      everChangesByRegime: matched.filter(({ fitted }) => new Set(fitted.byState).size > 1).length,
      winsEveryPhase: matched.filter(({ conditional }) => conditional.weakestPhase > EPS).length,
      winsEveryPhaseAgainstBoth: matched.filter(({ conditional, aheadOfUnconditional }) =>
        conditional.weakestPhase > EPS && aheadOfUnconditional).length }];
  })) };
}

function auditVolatilityWaits({ market, usd, cathay, southern, fromUsd, fromCathay, fromSouthern }) {
  const build = (rows, from) => {
    const blocks = makeBlocks({ rows, market, from, lot: 4000 });
    const states = priorVolatilityStates(rows, market);
    return blocks.map((block) => ({ block, states }));
  };
  const walk = (blocks) => blocks.slice(1).map((test, i) => compareVolatilityBlocks(blocks[i], test)).filter(Boolean);
  const usdBlocks = build(usd, fromUsd), cathayBlocks = build(cathay, fromCathay), southernBlocks = build(southern, fromSouthern);
  const transfer = (training, testing) => testing.flatMap((test) => {
    const end = `${Number(test.block.from.slice(0, 4)) - 1}-12-31`;
    const train = training.find(({ block }) => block.through === end);
    const result = train && compareVolatilityBlocks(train, test);
    return result ? [result] : [];
  });
  return { scope: "historical_as_of_volatility_regime_no_production_change",
    setup: { trailingReturns: RETURN_WINDOW, rankAgainstEarlierSessions: RANK_WINDOW, percentiles: [20, 80],
      minTrainingMonthsPerPhasePerState: MIN_STATE_MONTHS, lagDays: LAGS }, usd: report(walk(usdBlocks)),
    cathay: report(walk(cathayBlocks)), southernTransferFromCathay: report(transfer(cathayBlocks, southernBlocks)),
    cathayTransferFromUsd: report(transfer(usdBlocks, cathayBlocks)), southernTransferFromUsd: report(transfer(usdBlocks, southernBlocks)) };
}

module.exports = { auditVolatilityWaits, compareVolatilityBlocks, priorVolatilityStates, scorePolicy, LAGS, MIN_STATE_MONTHS };
