const { buildJointRulePanel, NAMES } = require("./top-up-joint-rule-screen");
const { summarizePaydays } = require("./top-up-joint-paydays");
const { terminalEdges } = require("./top-up-joint-terminal");

const DAYS = Array.from({ length: 28 }, (_, i) => i + 1), LANES = DAYS.length * 2;
const EPS = 1e-9, PARTS = [25, 50, 75];
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

function blendedEdges(edges, mix) {
  if (mix.length < 1 || mix.length > 2 || mix.some(({ rule, percent }) => !edges[rule] ||
      !Number.isSafeInteger(percent) || percent <= 0) || mix.reduce((sum, { percent }) => sum + percent, 0) !== 100) {
    throw new Error("A mix must allocate the same entire contribution to at most two rules");
  }
  const length = edges[mix[0].rule].length;
  if (!length || mix.some(({ rule }) => edges[rule].length !== length || edges[rule].some((value) => !Number.isFinite(value)))) {
    throw new Error("Each component needs identical funded lanes");
  }
  return Array.from({ length }, (_, lane) => mix.reduce((sum, { rule, percent }) => sum + edges[rule][lane] * percent / 100, 0));
}

function fitMaximinMix(edges, keys = NAMES) {
  const best = (choices, fallback) => choices.reduce((winner, mix) => {
    const scores = blendedEdges(edges, mix), weakestPercent = Math.min(...scores);
    return weakestPercent > winner.weakestPercent + EPS ? { mix, weakestPercent, meanPercent: mean(scores) } : winner;
  }, fallback);
  const baseline = { mix: [{ rule: "earliest", percent: 100 }], weakestPercent: 0, meanPercent: 0 };
  const pure = best(keys.map((rule) => [{ rule, percent: 100 }]), baseline);
  const pairs = keys.flatMap((left, i) => keys.slice(i + 1).flatMap((right) => PARTS.map((p) =>
    [{ rule: left, percent: p }, { rule: right, percent: 100 - p }])));
  const pairAllowed = best(pairs, pure);
  return { pure, pairAllowed, eligibleMixes: pairs.length + keys.length,
    continuousPairCeiling: exactPairCeiling(edges, keys, pairAllowed) };
}

function exactPairCeiling(edges, keys, initial) {
  let best = initial;
  for (let left = 0; left < keys.length; left++) {
    for (const right of keys.slice(left + 1)) {
      const a = edges[keys[left]], b = edges[right], slopes = a.map((x, i) => x - b[i]);
      // The lower envelope of the lane lines peaks at an endpoint or an intersection.
      for (let i = 0; i < a.length; i++) {
        for (let j = i + 1; j < a.length; j++) {
          if (slopes[i] === slopes[j]) continue;
          const weight = (b[j] - b[i]) / (slopes[i] - slopes[j]);
          if (!(weight > 0 && weight < 1)) continue;
          let weakestPercent = Infinity;
          for (let lane = 0; lane < a.length && weakestPercent > best.weakestPercent + EPS; lane++) {
            weakestPercent = Math.min(weakestPercent, b[lane] + weight * slopes[lane]);
          }
          if (weakestPercent <= best.weakestPercent + EPS) continue;
          best = { mix: [{ rule: keys[left], percent: 100 * weight }, { rule: right, percent: 100 * (1 - weight) }],
            weakestPercent, meanPercent: mean(b.map((x, lane) => x + weight * slopes[lane])) };
        }
      }
    }
  }
  return best;
}

const fit = (rows) => fitMaximinMix(Object.fromEntries(NAMES.map((key) => [key, terminalEdges(rows, () => key, LANES)])));

function auditJointMix(options) {
  const { through, annual } = buildJointRulePanel({ ...options, paydays: DAYS });
  const choices = annual.flatMap((test) => {
    const train = annual.filter(({ year, mark }) => year >= test.year - 6 && year < test.year && mark < test.from).slice(-5);
    if (train.length !== 5 || train.some(({ year }, i) => year !== train[0].year + i)) return [];
    return [{ year: test.year, trainedYears: train.map(({ year }) => year), trainMark: train.at(-1).mark, ...fit(train) }];
  });
  const selectedYears = new Map(choices.map((row) => [row.year, row]));
  const evaluation = annual.filter(({ year }) => selectedYears.has(year));
  if (evaluation.length < 5) throw new Error("Need at least five years of strictly historical choices");
  const run = (rows) => {
    const score = (policy) => {
      const projected = rows.map((row) => ({ ...row, rules: { assigned: blendedEdges(row.rules, selectedYears.get(row.year)[policy].mix) } }));
      return summarizePaydays(terminalEdges(projected, () => "assigned", LANES));
    };
    return { start: rows[0].year, end: rows.at(-1).year, mark: rows.at(-1).mark, months: rows.length * 12,
      chosenPure: score("pure"), chosenMix: score("pairAllowed"),
      fixedShallow1: summarizePaydays(terminalEdges(rows, () => "shallow1", LANES)),
      perfectSelectionOfOneFixedMix: fit(rows) };
  };
  return { scope: "historical_two_rule_blends_uncapped_equal_capital_not_new_evidence", through, paydays: DAYS,
    splitGridPercent: PARTS, choices, full: run(evaluation),
    rollingFiveYears: evaluation.slice(0, -4).map((_, i) => run(evaluation.slice(i, i + 5))) };
}

module.exports = { auditJointMix, blendedEdges, fitMaximinMix };
