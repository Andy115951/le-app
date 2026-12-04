const { buildJointRulePanel, NAMES } = require("./top-up-joint-rule-screen");
const { terminalEdges } = require("./top-up-joint-terminal");
const { summarizePaydays } = require("./top-up-joint-paydays");
const { solveConvexCeiling } = require("./top-up-joint-convex");

const DAYS = Array.from({ length: 28 }, (_, i) => i + 1), LANES = DAYS.length * 2, EPS = 1e-9;
const BANDS = [[1, 9], [10, 19], [20, 28]];
const SCOPES = { shared: [[1, 28]], grouped: BANDS }, OBJECTIVES = ["mean", "weakest"];
const mean = (xs) => xs.reduce((sum, n) => sum + n, 0) / xs.length;

function lanesFor(from, to) {
  const one = DAYS.filter((day) => day >= from && day <= to).map((day) => day - 1);
  return [...one, ...one.map((lane) => lane + DAYS.length)];
}

function chooseForLanes(returns, lanes, objective) {
  return Object.entries(returns).reduce((best, [rule, edges]) => {
    const subset = lanes.map((lane) => edges[lane]);
    const score = objective === "weakest" ? Math.min(...subset) : mean(subset);
    return score > best.score + EPS ? { rule, score } : best;
  }, { rule: "earliest", score: 0 });
}

function applyChoices(rules, decisions) {
  return rules.earliest.map((_, lane) => {
    const day = lane % DAYS.length + 1;
    const bucket = decisions.find(({ from, to }) => day >= from && day <= to);
    const edge = bucket && rules[bucket.rule]?.[lane];
    if (!Number.isFinite(edge)) throw new Error("Each naturally funded day must map to a priced chosen rule");
    return edge;
  });
}

function settledTrain(annual, test) {
  const train = annual.filter(({ year, mark }) => year >= test.year - 6 && year < test.year && mark < test.from).slice(-5);
  return train.length === 5 && train.every(({ year }, i) => year === train[0].year + i) ? train : null;
}

const trainingReturns = (rows) => Object.fromEntries(NAMES.map((rule) => [rule, terminalEdges(rows, () => rule, LANES)]));

function auditPaydayAdaptive(options) {
  const { through, annual } = buildJointRulePanel({ ...options, paydays: DAYS });
  const choices = annual.flatMap((test) => {
    const train = settledTrain(annual, test);
    if (!train) return [];
    const returns = trainingReturns(train);
    const fits = Object.fromEntries(Object.entries(SCOPES).flatMap(([scope, buckets]) => OBJECTIVES.map((objective) =>
      [`${scope}:${objective}`, buckets.map(([from, to]) => ({ from, to, ...chooseForLanes(returns, lanesFor(from, to), objective) }))])));
    return [{ year: test.year, trainYears: train.map(({ year }) => year), trainMark: train.at(-1).mark, fits }];
  });
  const byYear = new Map(choices.map((row) => [row.year, row.fits]));
  const test = annual.filter(({ year }) => byYear.has(year));
  if (test.length < 5) throw new Error("Need consecutive funded test years for each arrival group");
  const summarize = (rows) => Object.fromEntries(Object.keys(choices[0].fits).map((policy) => {
    const scored = rows.map((row) => ({ ...row, rules: { assigned: applyChoices(row.rules, byYear.get(row.year)[policy]) } }));
    return [policy, summarizePaydays(terminalEdges(scored, () => "assigned", LANES))];
  }));
  const window = (rows) => ({ from: rows[0].from, mark: rows.at(-1).mark, months: rows.length * 12, policies: summarize(rows) });
  return { scope: "historical_nominal_payday_groups_no_advance_funding_no_retraining_on_test", through, groups: BANDS, choices,
    full: window(test), fiveYears: test.slice(0, -4).map((_, i) => window(test.slice(i, i + 5))) };
}

function fitEachPayday(returns, dayCount = DAYS.length) {
  if (!Number.isSafeInteger(dayCount) || dayCount < 1 || Object.values(returns).some((edges) => edges.length !== dayCount * 2)) {
    throw new Error("Every rule needs both fund values for each nominal arrival");
  }
  const fits = Array.from({ length: dayCount }, (_, day) => solveConvexCeiling(Object.fromEntries(Object.entries(returns)
    .map(([rule, edges]) => [rule, [edges[day], edges[day + dayCount]]]))));
  const anywhere = Array.from({ length: dayCount * 2 }, (_, lane) => Math.max(...Object.values(returns).map((edges) => edges[lane])));
  return { fits, worstAchievablePercent: Math.min(...fits.map(({ achievedPercent }) => achievedPercent)),
    worstUpperPercent: Math.min(...fits.map(({ upperPercent }) => upperPercent)),
    pairedDaysWithPositiveCeiling: fits.filter(({ upperPercent }) => upperPercent > EPS).length,
    worstEvenChoosingByFundPercent: Math.min(...anywhere),
    positiveEvenChoosingByFund: anywhere.filter((edge) => edge > EPS).length };
}

function applyDayWeights(rules, fits) {
  const days = fits.length;
  return rules.earliest.map((_, lane) => Object.entries(fits[lane % days].weights)
    .reduce((sum, [rule, weight]) => sum + weight * rules[rule][lane], 0));
}

function auditPaydayLimit(options) {
  const { through, annual } = buildJointRulePanel({ ...options, paydays: DAYS });
  const choices = annual.flatMap((test) => {
    const train = settledTrain(annual, test);
    if (!train) return [];
    const fit = fitEachPayday(trainingReturns(train));
    return [{ year: test.year, trainYears: train.map(({ year }) => year), trainMark: train.at(-1).mark, ...fit }];
  });
  const byYear = new Map(choices.map(({ year, fits }) => [year, fits]));
  const test = annual.filter(({ year }) => byYear.has(year));
  if (test.length < 5) throw new Error("Need complete chronological funding years");
  const window = (rows) => {
    const scored = rows.map((row) => ({ ...row, rules: { assigned: applyDayWeights(row.rules, byYear.get(row.year)) } }));
    return { from: rows[0].from, mark: rows.at(-1).mark, months: rows.length * 12,
      assigned: summarizePaydays(terminalEdges(scored, () => "assigned", LANES)),
      hindsight: fitEachPayday(trainingReturns(rows)) };
  };
  return { scope: "historical_date_conditioned_allocation_upper_bound_not_a_buy_rule", through, choices,
    full: window(test), fiveYears: test.slice(0, -4).map((_, i) => window(test.slice(i, i + 5))) };
}

module.exports = { auditPaydayAdaptive, auditPaydayLimit, chooseForLanes, lanesFor, applyChoices, fitEachPayday, applyDayWeights };
