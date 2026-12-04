const { isDate } = require("./drawdown-vxn-study");

const TRAIN_MONTHS = 12, EPS = 1e-8;
const BASELINE = "earliest";
const CANDIDATES = ["direction", "fixedFit", "annualFit", "annualFitTenBps",
  "fixedAtArrival", "dropAtArrival", "fixedAtChoice", "dropAtChoice"];
const mean = (xs) => xs.length ? xs.reduce((sum, value) => sum + value, 0) / xs.length : null;
const monthIndex = (date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;

function pick(training, robust) {
  const value = (rows, key) => mean(rows.map(({ edges }) => edges[key]));
  let best = { policy: BASELINE, score: 0 };
  for (const policy of CANDIDATES) {
    const average = value(training, policy);
    const score = robust ? Math.min(value(training.slice(0, 6), policy), value(training.slice(6), policy),
      (average * training.length - Math.max(...training.map(({ edges }) => edges[policy]))) / (training.length - 1)) : average;
    if (score > best.score + EPS) best = { policy, score };
  }
  return best;
}

function replaySelector(months, size) {
  const decisionMonths = months.flatMap((test, i) => {
    const eligible = months.slice(0, i).filter(({ ready }) => ready && ready < test.first);
    const training = eligible.slice(-TRAIN_MONTHS);
    if (!test.bySize || training.length !== TRAIN_MONTHS || training.some((row, j) => !row.bySize ||
        (j && monthIndex(row.first) !== monthIndex(training[j - 1].first) + 1))) return [];
    const inputs = training.map(({ bySize }) => ({ edges: bySize[size] }));
    const document = (robust) => {
      const choice = pick(inputs, robust);
      return { ...choice, edgeVsEarliestPoints: choice.policy === BASELINE ? 0 : test.bySize[size][choice.policy] };
    };
    return [{ month: test.first.slice(0, 7), cutoff: test.first, lots: test.lots, trainingFrom: training[0].first.slice(0, 7),
      trainingThrough: training.at(-1).first.slice(0, 7), lastTrainingReady: training.map(({ ready }) => ready).sort().at(-1),
      naive: document(false), guarded: document(true), edges: test.bySize[size] }];
  });
  const means = Object.fromEntries(CANDIDATES.map((policy) => [policy, mean(decisionMonths.map(({ edges }) => edges[policy]))]));
  const hindsightPolicy = decisionMonths.length ?
    [BASELINE, ...CANDIDATES].reduce((best, key) => (means[key] ?? 0) > (means[best] ?? 0) + EPS ? key : best) : null;
  const summarize = (name) => {
    const edges = decisionMonths.map((r) => r[name].edgeVsEarliestPoints);
    const best = edges.indexOf(Math.max(...edges));
    const worstOmitEvaluationMonth = edges.length > 1 ? { month: decisionMonths[best].month,
      meanEdgeVsEarliestPoints: mean(edges.filter((_, i) => i !== best)) } : null;
    return { usedWaitingPolicyMonths: decisionMonths.filter((r) => r[name].policy !== BASELINE).length,
      meanEdgeVsEarliestPoints: mean(edges), positiveMonths: edges.filter((edge) => edge > EPS).length,
      negativeMonths: edges.filter((edge) => edge < -EPS).length, worstOmitEvaluationMonth };
  };
  return { months: decisionMonths.length, alternatives: decisionMonths.reduce((sum, { lots }) => sum + lots, 0),
    naive: summarize("naive"), guarded: summarize("guarded"),
    hindsightFixedWinner: { policy: hindsightPolicy, meanEdgeVsEarliestPoints: hindsightPolicy === null ? null : means[hindsightPolicy] ?? 0 },
    fixedPolicyMeansVsEarliestPoints: means, decisions: decisionMonths.map(({ edges, ...row }) => row) };
}

function buildExecutionSelector(calendar, panels) {
  const sizes = Object.keys(panels);
  if (!calendar.length || !sizes.length || calendar.some(({ date, ready }, i) =>
    !isDate(date) || (ready !== null && (!isDate(ready) || ready <= date)) || (i && date <= calendar[i - 1].date))) {
    throw new Error("Need an ordered arrival calendar and later, nullable outcome availability");
  }
  const allowed = new Set(calendar.map(({ date }) => date));
  const tables = Object.fromEntries(sizes.map((size) => {
    const entries = panels[size];
    const table = new Map(entries.map(({ date, edges }) => [date, edges]));
    if (table.size !== entries.length || entries.some(({ date, edges }) => !allowed.has(date) ||
        CANDIDATES.some((policy) => !Number.isFinite(edges[policy])))) throw new Error("Need unique paired selector dates and all candidate values");
    return [size, table];
  }));
  const byMonth = new Map();
  for (const row of calendar) {
    const month = row.date.slice(0, 7);
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month).push(row);
  }
  const keys = [...byMonth.keys()];
  const boundaryMonthsExcluded = [...new Set([keys[0], keys.at(-1)])];
  const months = keys.slice(1, -1).map((key) => {
    const rows = byMonth.get(key);
    const ready = rows.every((row) => row.ready !== null) ? rows.map((row) => row.ready).sort().at(-1) : null;
    const complete = rows.every(({ date }) => sizes.every((size) => tables[size].has(date)));
    return { first: rows[0].date, lots: rows.length, ready,
      bySize: complete ? Object.fromEntries(sizes.map((size) => [size, Object.fromEntries(CANDIDATES.map((policy) =>
        [policy, mean(rows.map(({ date }) => tables[size].get(date)[policy]))]))])) : null };
  });
  return { scope: "historical_monthly_selector_timely_announced_capacity_no_prospective_evidence", trainingMonths: TRAIN_MONTHS,
    candidates: CANDIDATES, boundaryMonthsExcluded, incompleteMonths: months.filter(({ bySize }) => !bySize).map(({ first }) => first.slice(0, 7)),
    bySize: Object.fromEntries(sizes.map((size) => [size, replaySelector(months, size)])) };
}

module.exports = { buildExecutionSelector, CANDIDATES };
