const test = require("node:test");
const assert = require("node:assert/strict");
const { weakestCutoffWithMissLimit } = require("../lib/top-up-cutoff-friction");
const { auditCutoffMissEnvelope } = require("../lib/top-up-cutoff-miss-envelope");
const { solveSharedCutoffBound, worstWitness, checkWitnessPrice } = require("../lib/top-up-shared-cutoff-bound");

test("the bounded ratio separator agrees with exhaustive subsets, including skip and unequal baseline weights", () => {
  const lanes = [[1, 5], [3, 1], [3, 8], [7, 5], [1, 3]].map(([early, late], i) =>
    [early, late].map((weight, k) => ({ weight, grossPayoff: ((3 * i + 2 * k) % 6 - 2) / 4, movedPayoff: (i + k) / 3 })));
  const fee = 25;
  for (const cancelled of [null, 0, 1, 2, 3, 4]) for (let cap = 0; cap <= lanes.length; cap++) {
    let expected = Infinity;
    for (let mask = 0; mask < 2 ** lanes.length; mask++) {
      const access = lanes.map((_, i) => (mask >> i) & 1);
      if (access.reduce((a, b) => a + b, 0) > cap) continue;
      let value = 0, weight = 0;
      lanes.forEach((pair, i) => {
        const row = pair[access[i]];
        if (i !== cancelled) value += row.grossPayoff - row.movedPayoff * fee / (10000 + fee);
        weight += row.weight;
      });
      expected = Math.min(expected, value / weight);
    }
    const actual = weakestCutoffWithMissLimit(lanes, fee, cancelled, cap);
    assert.ok(actual.missed.length <= cap);
    assert.ok(Math.abs(actual.edgePercent - expected) < 1e-10, `cap=${cap}; skip=${cancelled}`);
  }
});

test("an ideal-access fit cannot be silently refitted on a later, larger miss limit", () => {
  const months = ["2020-01", "2020-02", "2020-03"];
  const panel = (id, timely, late) => ({ id, months, lanes: months.map(() =>
    [timely, late].map((wait) => ({ weight: 1, payoff: { earliest: 0, wait } }))) });
  const report = auditCutoffMissEnvelope([panel("transfer:synthetic", 1, -5), panel("southern:synthetic", 0.6, -4)],
    ["earliest", "wait"], { worstWitness, checkWitnessPrice,
      solve: (sets, keys, skip, maxMissed) => solveSharedCutoffBound(sets, keys, skip, { maxMissed }) });
  const { byLimit } = report;
  assert.ok(byLimit[0].oneSharedSkip.fittedSouthern.edgePercent > 0);
  assert.equal(byLimit[1].oneSharedSkip.pooledHindsight.weights.earliest, 1);
  assert.equal(byLimit[1].oneSharedSkip.fittedSouthern.edgePercent, 0);
  assert.ok(byLimit[1].oneSharedSkip.onTimeFitSouthern.edgePercent < 0);
  assert.equal(byLimit[1].oneSharedSkip.onTimeFitSouthern.missed.length, 1);
});
