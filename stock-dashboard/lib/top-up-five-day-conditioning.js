const { fitLag } = require("./top-up-five-day-regime");
const { releaseMatrix } = require("./top-up-normalized-one-day-ceiling");

const DIRECTIONS = ["down", "notDown"];

function conditionalMatrix(plan, direction, indicator, protocol) {
  return releaseMatrix(plan, plan.filter(({ deposit }) => deposit).map((row) =>
    ({ direction: direction(row), indicator: indicator(row) })), protocol, 5);
}

function learnConditionalLag(plan, parent, direction, indicator, states, protocol) {
  if (parent.status !== "trained") return parent;
  const training = conditionalMatrix(plan, direction, indicator, protocol);
  if (training.failure) return training.failure;
  if (training.mark !== parent.trainMark) throw new Error("The nested policies need the same training block");
  const splits = Object.fromEntries(DIRECTIONS.map((group) => {
    const cells = Object.fromEntries(states.map((key) => [key, fitLag(training.lots.filter(({ active }) =>
      active.direction === group && active.indicator === key))]));
    return [group, { cells, active: Object.values(cells).every(({ trainingEdgePercent }) => trainingEdgePercent !== null) }];
  }));
  return { status: "trained", parent, splits };
}

function conditionalLag(model, { direction, indicator }) {
  const split = model.splits[direction];
  return indicator && split.active ? split.cells[indicator].lag : model.parent.fit[direction].lag;
}

function measureConditionalLag(model, plan, direction, indicator, protocol) {
  if (model.status !== "trained") return model;
  if (!plan.length) return { status: "missing_complete_block" };
  const evaluation = conditionalMatrix(plan, direction, indicator, protocol);
  if (evaluation.failure) return evaluation.failure;
  const baseline = evaluation.lots.map(({ active }) => model.parent.fit[active.direction].lag);
  const conditioned = evaluation.lots.map(({ active }) => conditionalLag(model, active));
  const parent = evaluation.score(baseline), augmented = evaluation.score(conditioned);
  const altered = conditioned.flatMap((lag, i) => lag !== baseline[i] ? [i] : []);
  const omitted = altered.map((i) => evaluation.score(conditioned.map((lag, j) => j === i ? baseline[j] : lag)).edgeVsEarliestPercent -
    parent.edgeVsEarliestPercent);
  return { status: "priced", mark: evaluation.mark, lots: evaluation.lots.length, principalCents: evaluation.principalCents,
    covered: evaluation.lots.filter(({ active }) => active.indicator !== null).length, changed: altered.length,
    parent, augmented, incrementPoints: augmented.edgeVsEarliestPercent - parent.edgeVsEarliestPercent,
    omitOneChangeRangePoints: omitted.length ? [Math.min(...omitted), Math.max(...omitted)] : null };
}

function scoreConditionalLag(model, plan, direction, indicator, protocol) {
  if (model.status === "trained" && plan.length && model.parent.trainMark >= plan[0].date) {
    throw new Error("The indicator fit must end before the first holdout deposit");
  }
  return measureConditionalLag(model, plan, direction, indicator, protocol);
}

function scoreEarlierConditionalLag({ model, training, plan, direction, indicator, protocol }) {
  if (model.status !== "trained") return model;
  const trainingStart = training[0]?.date;
  if (!trainingStart || model.parent.trainMark !== training.at(-1).date ||
      model.parent.fit.all.lots !== training.filter(({ deposit }) => deposit).length ||
      (plan.length && plan.at(-1).date >= trainingStart)) {
    throw new Error("Reverse-time sensitivity requires a known training interval and an entirely earlier evaluation");
  }
  return { ...measureConditionalLag(model, plan, direction, indicator, protocol),
    scope: "reverse_time_sensitivity_not_tradeable", trainingStart };
}

module.exports = { conditionalLag, learnConditionalLag, scoreConditionalLag, scoreEarlierConditionalLag };
