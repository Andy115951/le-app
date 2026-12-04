const test = require("node:test");
const assert = require("node:assert/strict");
const { auditRollingCutoffWeights, rollingCutoffFolds } = require("../lib/top-up-cutoff-roll");
const { solveSharedCutoffBound, worstWitness, checkWitnessPrice } = require("../lib/top-up-shared-cutoff-bound");

const months = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2024, i, 1)).toISOString().slice(0, 7));

test("rolling fits have a full unused funding month and score each later month once", () => {
  const folds = rollingCutoffFolds(months);
  assert.deepEqual(folds, [
    { trainStart: 0, trainEnd: 12, testStart: 13, testEnd: 19 },
    { trainStart: 6, trainEnd: 18, testStart: 19, testEnd: 25 },
    { trainStart: 12, trainEnd: 24, testStart: 25, testEnd: 30 }
  ]);
  assert.throws(() => rollingCutoffFolds(months.slice(0, 13)), /ordered, mature/);
  assert.throws(() => rollingCutoffFolds([...months].reverse()), /ordered, mature/);
});

test("changing scores from the embargo onward cannot alter the first committed weight", () => {
  const run = (shifted) => {
    const lanes = months.map((_, i) => [0, 1].map((offset) => ({
      weight: 1 + offset, payoff: { earliest: 0, a: (i < 12 ? 1 : shifted) * (1 + offset) }
    })));
    return auditRollingCutoffWeights([{ id: "synthetic", months, lanes }], ["earliest", "a"],
      { solve: solveSharedCutoffBound, worstWitness, checkWitnessPrice });
  };
  const normal = run(-1), changed = run(1);
  assert.deepEqual(normal.folds[0], changed.folds[0]);
  assert.ok((normal.folds[0].weights.a ?? 0) > 0.999);
  assert.deepEqual(normal.testMonths, months.slice(13));
  assert.ok(normal.rolling.oneSharedSkip.edgePercent > normal.frozenFirst.oneSharedSkip.edgePercent);
  assert.ok(changed.rolling.oneSharedSkip.edgePercent > 0);
});
