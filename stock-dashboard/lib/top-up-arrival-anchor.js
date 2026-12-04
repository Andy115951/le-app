const { makeBlocks, prepareBlock } = require("./top-up-threshold-search");
const { matureQueuePlans } = require("./top-up-payoff-queue");
const { overlapClusters } = require("./top-up-shallow-one-history");
const { WAIT, SETTLEMENT } = require("./top-up-pullback-ladder");

const EDGES_EPS = 1e-9;
const DROP_BPS = [50, 100, 200, 300];
const DEADLINES = [3, 5, 10, 22];
const ANCHORS = DEADLINES.flatMap((lag) => DROP_BPS.map((dropBps) => ({ lag, dropBps })));
const FIXED = [0, 1, ...DEADLINES].map((lag) => ({ lag, dropBps: null }));
const TRAIN_MIN = 48, TEST_MIN = 12, LOT = 4000;
const mean = (xs) => xs.length ? xs.reduce((sum, x) => sum + x, 0) / xs.length : null;

function latestPriorCloses(rows, market) {
  let known = -1;
  return rows.map(({ date }) => {
    while (market[known + 1]?.date < date) known++;
    return market[known]?.adjustedClose ?? null;
  });
}

function anchorLag(closes, start, { lag, dropBps }) {
  if (dropBps === null) return lag;
  const anchor = closes[start];
  if (!(anchor > 0)) throw new Error("Each arrival needs a known prior close");
  const trigger = 1 - dropBps / 10000;
  for (let i = 1; i < lag; i++) {
    const close = closes[start + i];
    if (!(close > 0)) throw new Error("Each checkpoint needs a known prior close");
    if (close / anchor <= trigger + 1e-12) return i;
  }
  return lag;
}

function panel(block, closes, rule) {
  const score = block.scoreArrivalPolicy((start) => anchorLag(closes, start, rule));
  return score && { rule, ...score, worstPhaseEdgePercent: Math.min(...Object.values(score.phaseEdges)) };
}

function pick(scores, metric) {
  return scores.reduce((best, score) => score && (!best || score[metric] > best[metric] + EDGES_EPS) ? score : best, null);
}

function compareWindows(train, test) {
  if (train.block.mark >= test.block.from) throw new Error("Training must settle before the test starts");
  if (train.block.months < TRAIN_MIN || test.block.months < TEST_MIN) return null;
  const scoreTrain = (rule) => panel(train.block, train.closes, rule);
  const scoreTest = (rule) => panel(test.block, test.closes, rule);
  const earliest = scoreTrain(FIXED[0]);
  if (!earliest || !scoreTest(FIXED[0])) return { status: "unmatched_earliest_principal" };
  const anchored = [earliest, ...ANCHORS.map(scoreTrain)];
  const fixed = FIXED.map(scoreTrain);
  const selected = Object.fromEntries(["meanEdgePercent", "worstPhaseEdgePercent"].map((metric) => {
    const anchorChoice = pick(anchored, metric), fixedChoice = pick(fixed, metric);
    const chosen = anchorChoice.rule.dropBps !== null && anchorChoice[metric] > fixedChoice[metric] + EDGES_EPS;
    const anchorTest = scoreTest(anchorChoice.rule), fixedTest = scoreTest(fixedChoice.rule);
    return [metric, { train: { anchorChoice, fixedChoice }, tested: { anchor: anchorTest, fixed: fixedTest,
      guarded: chosen ? anchorTest : scoreTest(earliest.rule) },
    anchorBeatsFixedEveryPhase: !!anchorTest && !!fixedTest && Object.keys(anchorTest.phaseEdges).every((day) =>
      anchorTest.phaseEdges[day] > fixedTest.phaseEdges[day] + EDGES_EPS),
    activatedGuardedAnchor: chosen }];
  }));
  return { status: "scored", trainFrom: train.block.from, trainMark: train.block.mark, trainMonths: train.block.months,
    testFrom: test.block.from, testMark: test.block.mark, testMonths: test.block.months, selected,
    peakOnePercent: test.block.price(100), fixedIllustration: scoreTest({ lag: 5, dropBps: 100 }) };
}

function describe(windows) {
  return Object.fromEntries(["meanEdgePercent", "worstPhaseEdgePercent"].map((metric) => {
    const slices = windows.filter(({ status }) => status === "scored").map(({ selected }) => selected[metric]);
    const paired = slices.filter(({ tested: { anchor, fixed } }) => anchor && fixed);
    return [metric, { beatsFixedEveryPhase: slices.filter(({ anchorBeatsFixedEveryPhase }) => anchorBeatsFixedEveryPhase).length,
      matchedAnchorAndFixed: paired.length, meanAnchorMinusFixedPoints: mean(paired.map(({ tested: { anchor, fixed } }) =>
        anchor.meanEdgePercent - fixed.meanEdgePercent)),
      activatedGuardedAnchor: slices.filter(({ activatedGuardedAnchor }) => activatedGuardedAnchor).length,
      arms: Object.fromEntries(["anchor", "fixed", "guarded"].map((key) => {
        const results = slices.map(({ tested }) => tested[key]).filter(Boolean);
        return [key, { scored: results.length, meanEdgePercent: mean(results.map((row) => row.meanEdgePercent)),
          beatsEarliestEveryPhase: results.filter(({ worstPhaseEdgePercent }) => worstPhaseEdgePercent > EDGES_EPS).length }];
      })) }];
  }));
}

function auditArrivalAnchor({ market, usd, cathay, southern, fromUsd, fromCathay, fromSouthern }) {
  const build = (rows, from) => {
    const blocks = makeBlocks({ rows, market, from, lot: LOT });
    const closes = latestPriorCloses(rows, market);
    return blocks.map((block) => ({ block, closes }));
  };
  const chronological = (blocks) => blocks.slice(1).map((test, i) => compareWindows(blocks[i], test)).filter(Boolean);
  const usdWindows = chronological(build(usd, fromUsd));
  const cathayBlocks = build(cathay, fromCathay), cathayWindows = chronological(cathayBlocks);
  const southernWindows = build(southern, fromSouthern).flatMap((test) => {
    const year = Number(test.block.from.slice(0, 4));
    const train = cathayBlocks.find(({ block }) => block.through === `${year - 1}-12-31`);
    const transfer = train && compareWindows(train, test);
    return transfer ? [transfer] : [];
  });
  const report = (windows) => ({ windows, summary: describe(windows) });
  return { scope: "chronological_historical_arrival_anchor_no_prospective_evidence", dropBps: DROP_BPS,
    deadlines: DEADLINES, minTrainingMonths: TRAIN_MIN, minTestMonths: TEST_MIN,
    usd: report(usdWindows), cathay: report(cathayWindows), southernTransferFromCathay: report(southernWindows) };
}

function priceAnchorMenu(block, closes) {
  const blind = FIXED.map((rule) => panel(block, closes, rule));
  const anchor = [blind[0], ...ANCHORS.map((rule) => panel(block, closes, rule))];
  if (![...anchor, ...blind].every(Boolean)) return null;
  const weakest = "worstPhaseEdgePercent";
  const sharedAnchor = pick(anchor, weakest), sharedFixed = pick(blind, weakest);
  const phaseSpecificAnchor = Object.fromEntries(Object.keys(sharedAnchor.phaseEdges).map((day) => {
    const best = pick(anchor.map((score) => ({ rule: score.rule, edgePercent: score.phaseEdges[day] })), "edgePercent");
    return [day, best];
  }));
  return { sharedAnchor, sharedFixed, phaseSpecificAnchor,
    phaseSpecificWorstPercent: Math.min(...Object.values(phaseSpecificAnchor).map(({ edgePercent }) => edgePercent)) };
}

function summarizeCeilings(windows, hurdle) {
  const priced = windows.filter(({ ceiling }) => ceiling);
  const choose = (edge) => {
    const points = priced.map(({ from, mark, ceiling }) => ({ from, mark, edgePercent: edge(ceiling) }));
    const clears = points.filter(({ edgePercent }) => edgePercent + EDGES_EPS >= hurdle);
    return { windowWins: points.filter(({ edgePercent }) => edgePercent > EDGES_EPS).length,
      windowClearsHurdle: clears.length, hurdleClusters: overlapClusters(clears),
      meanWeakestPercent: mean(points.map(({ edgePercent }) => edgePercent)), best: pick(points, "edgePercent") };
  };
  return { calendarMature: windows.length, priced: priced.length,
    sharedAnchor: choose(({ sharedAnchor }) => sharedAnchor.worstPhaseEdgePercent),
    sharedFixed: choose(({ sharedFixed }) => sharedFixed.worstPhaseEdgePercent),
    phaseSpecificAnchor: choose(({ phaseSpecificWorstPercent }) => phaseSpecificWorstPercent),
    sharedAnchorAheadOfSharedFixed: priced.filter(({ ceiling: { sharedAnchor, sharedFixed } }) =>
      sharedAnchor.worstPhaseEdgePercent > sharedFixed.worstPhaseEdgePercent + EDGES_EPS).length };
}

function auditAnchorCeiling({ rows, market, from, hurdle, horizons = [60] }) {
  if (!(Number.isFinite(hurdle) && hurdle > 0) || !horizons.length || horizons.some((months) => months !== 60 && months !== 12)) {
    throw new Error("Require a positive return hurdle and a supported funding horizon");
  }
  const plans = matureQueuePlans(rows.map((row, index) => ({ ...row, index })), from, WAIT + SETTLEMENT);
  const closes = latestPriorCloses(rows, market);
  return { scope: "historical_same_menu_lookahead_selection_not_a_strategy", through: rows.at(-1).date,
    hurdlePercent: hurdle, dropBps: DROP_BPS, deadlines: DEADLINES,
    horizons: horizons.map((months) => {
      const windows = plans.flatMap(({ start }, i) => {
        const end = plans[i + months - 1];
        if (!end) return [];
        const block = prepareBlock(rows, null, start, rows[end.markIndex].date, LOT, end.start.slice(0, 7) + "-28");
        if (block.months !== months) throw new Error("Calendar lost a nominal funding month");
        return [{ from: start, mark: block.mark, ceiling: priceAnchorMenu(block, closes) }];
      });
      let stop = "";
      const separate = windows.filter(({ from: start, mark }) => {
        if (start <= stop) return false;
        stop = mark;
        return true;
      });
      return { months, rolling: summarizeCeilings(windows, hurdle), disjoint: summarizeCeilings(separate, hurdle), windows };
    }) };
}

module.exports = { anchorLag, auditAnchorCeiling, auditArrivalAnchor, compareWindows, latestPriorCloses, priceAnchorMenu };
