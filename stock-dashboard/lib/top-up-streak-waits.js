const { makeBlocks } = require("./top-up-threshold-search");

const EPS = 1e-9, MIN_TRIGGERS = 4;
const WAIT_DAYS = [1, 3, 5], STREAK_LENGTHS = [2, 3, 4], DIRECTIONS = [1, -1];
const EARLIEST = { days: 0, length: 0, direction: 0 };
const RULES = WAIT_DAYS.flatMap((days) => STREAK_LENGTHS.flatMap((length) =>
  DIRECTIONS.map((direction) => ({ days, length, direction }))));
const mean = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

function priorStreaks(rows, market) {
  let known = -1, streak = 0;
  return rows.map(({ date }) => {
    while (market[known + 1]?.date < date) {
      const previous = market[known]?.adjustedClose, current = market[++known].adjustedClose;
      const step = previous === undefined ? 0 : Math.sign(current - previous);
      streak = step === 0 ? 0 : Math.sign(streak) === step ? streak + step : step;
    }
    return streak;
  });
}

function price(block, streaks, rule, rotate = 0, skip = -1) {
  const touched = new Map();
  const score = block.scoreArrivalPolicy((index, j, arrivals) => {
    const at = rotate ? arrivals[(j + rotate) % arrivals.length] : index;
    const wait = j !== skip && rule.days && streaks[at] * rule.direction >= rule.length ? rule.days : 0;
    touched.set(arrivals, (touched.get(arrivals) ?? 0) + Number(wait > 0));
    return wait;
  });
  return score && { ...score, rule, triggers: [...touched.values()], weakestPhase: Math.min(...Object.values(score.phaseEdges)) };
}

function compareStreakBlocks(train, test) {
  if (train.block.months < 48 || test.block.months < 12) return null;
  if (!train.block.mark || train.block.mark >= test.block.from) throw new Error("Training must settle before testing");
  const earliest = price(train.block, train.streaks, EARLIEST);
  if (!earliest) return { status: "training_baseline_unmatched", testFrom: test.block.from };
  const candidates = RULES.map((rule) => price(train.block, train.streaks, rule)).filter((score) =>
    score && score.triggers.every((count) => count >= MIN_TRIGGERS));
  const select = (key) => {
    const chosen = candidates.reduce((best, row) => row[key] > best[key] + EPS ? row : best, earliest);
    const evaluation = price(test.block, test.streaks, chosen.rule);
    const movements = chosen.rule.days && evaluation?.triggers.some(Boolean) ? [1, 3, 7] : [];
    const rotated = movements.map((offset) => price(test.block, test.streaks, chosen.rule, offset));
    const matchedRotation = rotated.length > 0 && rotated.every(Boolean);
    const cancellations = movements.length ? Array.from({ length: test.block.months }, (_, month) =>
      price(test.block, test.streaks, chosen.rule, 0, month)) : [];
    const worstAfterCancellationMeanPercent = cancellations.length && cancellations.every(Boolean)
      ? Math.min(...cancellations.map(({ meanEdgePercent }) => meanEdgePercent)) : null;
    return { chosen, evaluation, rotated, beatsAllRotatedEveryPhase: !!matchedRotation && Object.keys(evaluation.phaseEdges)
      .every((day) => rotated.every(({ phaseEdges }) => evaluation.phaseEdges[day] > phaseEdges[day] + EPS)),
    worstAfterCancellationMeanPercent };
  };
  return { status: "scored", trainFrom: train.block.from, trainMark: train.block.mark, testFrom: test.block.from,
    testMark: test.block.mark, testMonths: test.block.months, supportedRules: candidates.length,
    mean: select("meanEdgePercent"), weakest: select("weakestPhase") };
}

function summarize(windows) {
  return Object.fromEntries(["mean", "weakest"].map((key) => {
    const arms = windows.filter(({ status }) => status === "scored").map((row) => row[key]);
    const scored = arms.filter(({ evaluation }) => evaluation);
    return [key, { scored: scored.length, fittedNonzero: arms.filter(({ chosen }) => chosen.rule.days > 0).length,
      active: scored.filter(({ evaluation }) => evaluation.triggers.some(Boolean)).length,
      meanEdgePercent: mean(scored.map(({ evaluation }) => evaluation.meanEdgePercent)),
      winsEveryPhase: scored.filter(({ evaluation }) => evaluation.weakestPhase > EPS).length,
      winsEveryPhaseAndAllRotations: scored.filter(({ evaluation, beatsAllRotatedEveryPhase }) =>
        evaluation.weakestPhase > EPS && beatsAllRotatedEveryPhase).length }];
  }));
}

function auditStreakWaits({ market, usd, cathay, southern, fromUsd, fromCathay, fromSouthern }) {
  const build = (rows, from) => {
    const blocks = makeBlocks({ rows, market, from, lot: 4000 });
    const streaks = priorStreaks(rows, market);
    return blocks.map((block) => ({ block, streaks }));
  };
  const walk = (blocks) => blocks.slice(1).map((test, i) => compareStreakBlocks(blocks[i], test)).filter(Boolean);
  const cathayBlocks = build(cathay, fromCathay);
  const transferred = build(southern, fromSouthern).flatMap((test) => {
    const cutoff = `${Number(test.block.from.slice(0, 4)) - 1}-12-31`;
    const train = cathayBlocks.find(({ block }) => block.through === cutoff);
    const result = train && compareStreakBlocks(train, test);
    return result ? [result] : [];
  });
  const report = (windows) => ({ summary: summarize(windows), windows });
  return { scope: "historical_streak_rules_training_before_test_same_extra_principal", rules: RULES,
    minimumTrainingTriggersPerPhase: MIN_TRIGGERS, usd: report(walk(build(usd, fromUsd))),
    cathay: report(walk(cathayBlocks)), southernTransferFromCathay: report(transferred) };
}

module.exports = { auditStreakWaits, compareStreakBlocks, priorStreaks };
