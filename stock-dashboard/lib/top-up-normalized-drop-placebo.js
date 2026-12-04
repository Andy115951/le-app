const { isDate } = require("./drawdown-vxn-study");

const EPS = 1e-8;
const MAX_ARRANGEMENTS = 4096;
const average = (rows) => rows.reduce((sum, n) => sum + n, 0) / rows.length;

function choices(indices, count, offset = 0) {
  if (count === 0) return [[]];
  return indices.slice(offset, indices.length - count + 1).flatMap((index, i) =>
    choices(indices, count - 1, offset + i + 1).map((suffix) => [index, ...suffix]));
}

function quarterControls({ lots, active, score, maxArrangements = MAX_ARRANGEMENTS }) {
  if (lots.length !== active.length || lots.some(({ scheduledDate }, i) => !isDate(scheduledDate) ||
      (i && lots[i - 1].scheduledDate.slice(0, 7) >= scheduledDate.slice(0, 7)))) {
    throw new Error("Quarter controls need one chronologically ordered scheduled funding date per month");
  }
  const cohorts = new Map();
  for (const [index, { scheduledDate }] of lots.entries()) {
    const quarter = scheduledDate.slice(0, 4) + "-Q" + (Math.floor((Number(scheduledDate.slice(5, 7)) - 1) / 3) + 1);
    const group = cohorts.get(quarter) ?? { quarter, indices: [], triggerCount: 0 };
    group.indices.push(index);
    if (active[index]) group.triggerCount++;
    cohorts.set(quarter, group);
  }
  const groups = [...cohorts.values()].filter(({ triggerCount }) => triggerCount > 0);
  const options = groups.map(({ indices, triggerCount }) => choices(indices, triggerCount));
  const arrangements = options.reduce((product, group) => Math.min(maxArrangements + 1, product * group.length), 1);
  if (arrangements > maxArrangements) return { status: "arrangement_limit", atLeast: arrangements, limit: maxArrangements };
  if (arrangements === 1) return { status: "no_alternative", arrangements };
  const observed = score(active);
  if (!observed) return { status: "unmatched_observed", arrangements };

  const scores = [];
  const lags = active.map(() => false);
  function add(group) {
    if (group === options.length) {
      const row = score(lags);
      if (row) scores.push(row);
      return;
    }
    for (const alternative of options[group]) {
      for (const index of alternative) lags[index] = true;
      add(group + 1);
      for (const index of alternative) lags[index] = false;
    }
  }
  add(0);
  if (!scores.some((r) => Math.abs(r.edgeVsEarliestPercent - observed.edgeVsEarliestPercent) <= EPS &&
      Math.abs(r.cashWeightedDays - observed.cashWeightedDays) <= EPS)) {
    throw new Error("Quarter-control replay must include the observed lag arrangement");
  }
  const summarize = (rows) => {
    const values = rows.map(({ edgeVsEarliestPercent }) => edgeVsEarliestPercent).sort((a, b) => a - b);
    const less = values.filter((n) => n < observed.edgeVsEarliestPercent - EPS).length;
    const higher = values.filter((n) => n > observed.edgeVsEarliestPercent + EPS).length;
    const ties = values.length - less - higher;
    return { count: values.length, lower: less, equal: ties, higher, mean: average(values),
      median: (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2,
      rangePercent: [values[0], values.at(-1)] };
  };
  return { status: "priced", scope: "same_quarter_hindsight_placebo_not_probability",
    arrangements, observed, quarterCounts: groups.map(({ quarter, indices, triggerCount }) =>
      ({ quarter, eligibleMonths: indices.length, triggerCount })), comparable: summarize(scores),
    sameActualCashDays: summarize(scores.filter((r) => Math.abs(r.cashWeightedDays - observed.cashWeightedDays) <= EPS)) };
}

module.exports = { quarterControls };
