const POLICIES = Object.freeze(["fixed5", "fixed22", "dip3", "dual3"]);
const TRAIN_YEARS = 10;
const TEST_YEARS = 3;
const EPS = 1e-8;
const jan = (year) => `${year}-01-01`;
const month = (date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const mean = (xs) => xs.length ? xs.reduce((sum, x) => sum + x, 0) / xs.length : null;
const score = (rows, policy, versus = "earliest") => mean(rows.map(({ edges }) =>
  ((1 + edges[policy] / 100) / (1 + (edges[versus] ?? 0) / 100) - 1) * 100));

function chooseTimingPolicy(firstHalf, secondHalf) {
  const train = [...firstHalf, ...secondHalf];
  const scores = Object.fromEntries(POLICIES.map((policy) => [policy, {
    inSamplePercent: score(train, policy),
    byHalfPercent: [score(firstHalf, policy), score(secondHalf, policy)],
    vsFixedByHalfPercent: policy.endsWith("3") ?
      [score(firstHalf, policy, "fixed22"), score(secondHalf, policy, "fixed22")] : null
  }]));
  const ranked = [...POLICIES].sort((a, b) => scores[b].inSamplePercent - scores[a].inSamplePercent);
  const guarded = ranked.find((policy) => [...scores[policy].byHalfPercent,
    ...(scores[policy].vsFixedByHalfPercent ?? [])].every((value) => value > EPS)) ?? "earliest";
  return { forced: ranked[0], pooled: scores[ranked[0]].inSamplePercent > EPS ? ranked[0] : "earliest", guarded, scores };
}

function buildTimingSelection({ from, through, windows, markBlock }) {
  const fullyCoveredFrom = Number(from.slice(0, 4)) + (from.slice(5) === "01-01" ? 0 : 1);
  const coveredThroughYear = Number(through.slice(0, 4)) - (through.slice(5) === "12-31" ? 0 : 1);
  // Settlement as well as funding must precede the boundary of the next fold.
  const between = (start, end) => windows.filter(({ from: funded, mark }) => funded >= jan(start) && mark < jan(end));
  const comparable = (rows, start, years) => rows.length >= years * 12 - 1 && rows.length <= years * 12 && rows.every(
    ({ from: funded, equalDeployment }, i) => equalDeployment && month(funded) === start * 12 + i);
  const phases = [0, 1, 2].map((phase) => {
    const folds = [];
    for (let year = fullyCoveredFrom + TRAIN_YEARS + phase; year + TEST_YEARS - 1 <= coveredThroughYear; year += TEST_YEARS) {
      const first = between(year - TRAIN_YEARS, year - TRAIN_YEARS / 2);
      const second = between(year - TRAIN_YEARS / 2, year);
      const test = between(year, year + TEST_YEARS);
      if (!comparable(first, year - TRAIN_YEARS, TRAIN_YEARS / 2) ||
          !comparable(second, year - TRAIN_YEARS / 2, TRAIN_YEARS / 2) ||
          !comparable(test, year, TEST_YEARS)) {
        folds.push({ year, status: "not_comparable", reason: "missing_or_unmatched_monthly_lots" });
        continue;
      }
      const selection = chooseTimingPolicy(first, second);
      const terminal = markBlock(test);
      if (!terminal.equalDeployment) {
        folds.push({ year, status: "not_comparable", reason: "unequal_cumulative_deployment" });
        continue;
      }
      const projected = { earliest: 0, ...Object.fromEntries(POLICIES.map((policy) => [policy, terminal[policy]])) };
      folds.push({ year, status: "scored", trainLotsByHalf: [first.length, second.length],
        testLots: test.length, lastMark: terminal.mark, ...selection,
        forcedEdgePercent: projected[selection.forced], pooledEdgePercent: projected[selection.pooled],
        guardedEdgePercent: projected[selection.guarded],
        fixedPoliciesEdgePercent: projected });
    }
    const scored = folds.filter(({ status }) => status === "scored");
    return { phase, testedBlocks: scored.length, excludedBlocks: folds.length - scored.length,
      guardedChanges: scored.filter(({ guarded }) => guarded !== "earliest").length,
      meanForcedEdgePercent: mean(scored.map(({ forcedEdgePercent }) => forcedEdgePercent)),
      pooledChanges: scored.filter(({ pooled }) => pooled !== "earliest").length,
      meanPooledEdgePercent: mean(scored.map(({ pooledEdgePercent }) => pooledEdgePercent)),
      meanGuardedEdgePercent: mean(scored.map(({ guardedEdgePercent }) => guardedEdgePercent)),
      meanStaticEdgePercent: Object.fromEntries(POLICIES.map((policy) =>
        [policy, mean(scored.map(({ fixedPoliciesEdgePercent }) => fixedPoliciesEdgePercent[policy]))])), folds };
  });
  return { trainYears: TRAIN_YEARS, testYears: TEST_YEARS, phases,
    status: phases.some(({ testedBlocks }) => testedBlocks) ? "scored" : "insufficient_complete_comparable_history" };
}

module.exports = { buildTimingSelection, chooseTimingPolicy, POLICIES };
