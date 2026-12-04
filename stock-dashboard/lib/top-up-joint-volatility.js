const { pairedFundCalendars } = require("./top-up-fund-nav-transfer");
const { prepareBlock } = require("./top-up-threshold-search");
const { priorVolatilityStates, scorePolicy, LAGS, MIN_STATE_MONTHS } = require("./top-up-volatility-waits");

const SCHEDULE = [2018, 2020, 2022, 2024];
const LOT = 4000, EPS = 1e-9;
const MEASURES = ["mean", "weakest"];
const mean = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function fitJointVolatility(training, grade) {
  const all = (lags) => {
    const scores = training.map((quote) => grade(quote, lags));
    if (!scores.every(Boolean)) return null;
    if (scores.some(({ counts }) => !same(counts, scores[0].counts))) throw new Error("Training bases must use the same funded states");
    return { lags, counts: scores[0].counts, mean: mean(scores.map(({ meanEdgePercent }) => meanEdgePercent)),
      weakest: Math.min(...scores.map(({ weakestPhase }) => weakestPhase)) };
  };
  const controls = LAGS.map((lag) => all([lag, lag, lag]));
  if (!controls[0]) return null;
  const supported = [0, 1, 2].map((state) => controls[0].counts.every((counts) => counts[state] >= MIN_STATE_MONTHS));
  const pick = (scores, fallback, measure) => scores.reduce((best, item) => item && item[measure] > best[measure] + EPS ? item : best, fallback);
  return Object.fromEntries(MEASURES.map((measure) => {
    const fixed = pick(controls, controls[0], measure);
    const [low, middle, high] = supported.map((yes, i) => yes ? LAGS : [fixed.lags[i]]);
    const models = low.flatMap((lo) => middle.flatMap((mid) => high.map((hi) => all([lo, mid, hi]))));
    const conditional = pick(models, fixed, measure);
    return [measure, { fixed, conditional, supported }];
  }));
}

function evaluateFit(fits, boards, grade) {
  if (!fits) return null;
  return Object.fromEntries(MEASURES.map((measure) => {
    const fit = fits[measure];
    const score = ({ lags }) => boards.map((board) => grade(board, lags));
    const conditional = score(fit.conditional), fixed = score(fit.fixed);
    const matched = [...conditional, ...fixed].every(Boolean);
    const winsBoth = matched && conditional.every((result, i) => Object.keys(result.phaseEdges).every((phase) =>
      result.phaseEdges[phase] > Math.max(0, fixed[i].phaseEdges[phase]) + EPS));
    return [measure, { fit, conditional, fixed, matched, winsBoth }];
  }));
}

function auditJointVolatility({ market, cathay, guangfa }) {
  const paired = pairedFundCalendars({ reference: cathay, other: guangfa, from: "2013-01-01", through: "2025-12-31" });
  const ndx = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const reference = paired.rows[0].map((row) => ({ ...row, nav: ndx.get(row.date) }));
  if (reference.some(({ nav }) => !(nav > 0))) throw new Error("All common dates need a matching NDX close");
  const states = priorVolatilityStates(reference, market), grade = (block, lags) => scorePolicy(block, states, lags);
  const prepare = (from, through) => {
    const blocks = [...paired.rows, reference].map((rows) => prepareBlock(rows, null, from, through, LOT));
    if (blocks.some((block) => !same(block.fundingMonths, blocks[0].fundingMonths) || block.mark !== blocks[0].mark)) {
      throw new Error("Changing the valuation basis must not change the funded calendar");
    }
    return blocks;
  };
  const windows = SCHEDULE.map((year) => {
    const train = prepare(`${year - 5}-01-01`, `${year - 1}-12-31`);
    const test = prepare(`${year}-01-01`, `${year + 1}-12-31`);
    if (train[0].months < 48 || test[0].months < 12 || train[0].mark >= test[0].from) {
      throw new Error("Require completed training and nonoverlapping test blocks on the joint fund calendar");
    }
    return { from: test[0].from, mark: test[0].mark, trainFrom: train[0].from, trainMark: train[0].mark,
      trainMonths: train[0].months, testMonths: test[0].months,
      jointNav: evaluateFit(fitJointVolatility(train.slice(0, 2), grade), test.slice(0, 2), grade),
      sameCalendarNdx: evaluateFit(fitJointVolatility(train.slice(2), grade), test.slice(0, 2), grade) };
  });
  const summary = (key, measure) => {
    const paired = windows.map((window) => window[key]?.[measure]).filter((row) => row?.matched);
    return { paired: paired.length, winsOnBothFundsAndAllPhases: paired.filter(({ conditional }) => conditional.every(({ weakestPhase }) =>
      weakestPhase > EPS)).length, winsAgainstBothControls: paired.filter(({ winsBoth }) => winsBoth).length,
    averageByFund: [0, 1].map((i) => mean(paired.map(({ conditional }) => conditional[i].meanEdgePercent))),
    fixedAverageByFund: [0, 1].map((i) => mean(paired.map(({ fixed }) => fixed[i].meanEdgePercent))) };
  };
  return { scope: "joint_historical_rmb_nav_calendar_proxy_not_verified_subscriptions", modeledDays: paired.calendar.length,
    valuations: ["cathay", "guangfa"], through: paired.calendar.at(-1), windows,
    summary: Object.fromEntries(["jointNav", "sameCalendarNdx"].map((key) => [key,
      Object.fromEntries(MEASURES.map((measure) => [measure, summary(key, measure)]))])) };
}

module.exports = { auditJointVolatility, fitJointVolatility };
