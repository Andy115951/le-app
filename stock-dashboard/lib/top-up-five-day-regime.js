const { releaseMatrix } = require("./top-up-normalized-one-day-ceiling");

const LAGS = [0, 1, 3, 5];
const RETURN_SESSIONS = 5;
const MIN_LOTS = 12;
const EPS = 1e-8;

function trailingDirection(market) {
  const directionByDate = new Map(market.slice(RETURN_SESSIONS).map(({ date, adjustedClose }, i) =>
    [date, adjustedClose < market[i].adjustedClose ? "down" : "notDown"]));
  return ({ date, priorCloseDate }) => {
    const direction = directionByDate.get(priorCloseDate);
    if (!direction || priorCloseDate >= date) throw new Error("Need five complete market returns ending strictly before funding");
    return direction;
  };
}

function fitLag(rows) {
  if (rows.length < MIN_LOTS) return { lots: rows.length, lag: 0, trainingEdgePercent: null };
  let lag = 0, trainingEdgePercent = 0;
  for (const candidate of LAGS.slice(1)) {
    const edge = rows.reduce((sum, { values }) => sum + (values[candidate] / values[0] - 1) * 100, 0) / rows.length;
    if (edge > trainingEdgePercent + EPS) {
      lag = candidate;
      trainingEdgePercent = edge;
    }
  }
  return { lots: rows.length, lag, trainingEdgePercent };
}

function regimeMatrix(plan, direction, protocol) {
  return releaseMatrix(plan, plan.filter(({ deposit }) => deposit).map(direction), protocol, LAGS.at(-1));
}

function learnFiveDayRegime(trainPlan, direction, protocol) {
  if (!trainPlan?.length) return { status: "missing_complete_blocks" };
  const training = regimeMatrix(trainPlan, direction, protocol);
  if (training.failure) return { status: training.failure.status, block: "training" };
  const fit = { all: fitLag(training.lots), ...Object.fromEntries(["down", "notDown"].map((key) =>
    [key, fitLag(training.lots.filter(({ active }) => active === key))])) };
  return { status: "trained", trainMark: training.mark, fit };
}

function scoreFiveDayRegime(model, testPlan, direction, protocol, { auditOmissions = false } = {}) {
  if (model.status !== "trained") return model;
  if (!testPlan?.length) return { status: "missing_complete_blocks" };
  const { trainMark, fit } = model;
  if (trainMark >= testPlan[0].date) throw new Error("Training prices must end before the first evaluation deposit");
  const evaluation = regimeMatrix(testPlan, direction, protocol);
  if (evaluation.failure) return { status: evaluation.failure.status, block: "evaluation", fit };
  const { lots, score, principalCents, mark } = evaluation;
  const regimeLags = lots.map(({ active }) => fit[active].lag);
  const evaluate = (lags) => ({ ...score(lags), lagCounts: Object.fromEntries(LAGS.map((lag) =>
    [lag, lags.filter((n) => n === lag).length])) });
  const omissions = auditOmissions ? regimeLags.flatMap((lag, omitted) => lag ? [
    score(regimeLags.map((n, i) => i === omitted ? 0 : n)).edgeVsEarliestPercent
  ] : []) : [];
  return { status: "priced", scope: "historical_two_period_fit_and_holdout_not_prospective",
    trainMark, holdoutMark: mark, holdoutLots: lots.length, holdoutPrincipalCents: principalCents, fit,
    policies: {
      regime: { ...evaluate(regimeLags), ...(auditOmissions ? {
        omitOneWaitRangePercent: omissions.length ? [Math.min(...omissions), Math.max(...omissions)] : null
      } : {}) },
      pooled: evaluate(lots.map(() => fit.all.lag)),
      fixedFive: evaluate(lots.map(() => LAGS.at(-1)))
    } };
}

function evaluateFiveDayRegime(trainPlan, testPlan, direction, protocol) {
  if (!trainPlan?.length || !testPlan?.length) return { status: "missing_complete_blocks" };
  return scoreFiveDayRegime(learnFiveDayRegime(trainPlan, direction, protocol), testPlan, direction, protocol);
}

module.exports = { evaluateFiveDayRegime, fitLag, learnFiveDayRegime, scoreFiveDayRegime, trailingDirection };
