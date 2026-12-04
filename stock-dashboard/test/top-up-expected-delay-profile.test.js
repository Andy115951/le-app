const assert = require("node:assert/strict");
const test = require("node:test");
const { probabilityVertices, laneProbabilities, expectedScenarios } = require("../lib/top-up-expected-delay-profile");

const entries = ["2031-01-01", "2031-01-04"];
const stage = (one) => ({ earliest: 0, 1: one, 2: 0, 3: 0, 4: 0, 5: 0 });
const paths = [
  { units: 4, zeroCost: [stage(8), stage(12)], missedDates: [] },
  { units: 5, zeroCost: [stage(3), stage(0)], missedDates: [entries[1]] },
  { units: 6, zeroCost: [stage(0), stage(-1)], missedDates: [entries[0]] },
  { units: 2, zeroCost: [stage(0), stage(0)], missedDates: entries }
];

test("different stage margins can include jointly missed receipts without losing probability mass", () => {
  const rates = { miss15: 0.08, miss20: 0.1, both: 0.04 };
  const probs = laneProbabilities([15, 20], rates);
  assert.ok(Math.abs(probs.reduce((a, b) => a + b, 0) - 1) < 1e-12);
  assert.deepEqual(laneProbabilities([20], rates), [0.9, 0.1]);
  assert.throws(() => laneProbabilities([15, 20], { ...rates, both: 0.09 }), /Invalid marginal/);
  assert.equal(probabilityVertices(0.1).length, 5);
});

test("interior expected share ratios lie within the vertex bounds, with differing lane weights", () => {
  const row = { episode: entries[0], entries, stages: [15, 20], lanes: paths };
  const result = expectedScenarios("sample", [row], 0.1, "zeroCost", true);
  const raw = result.filter(({ restoredRound }) => !restoredRound).map(({ normalized }) =>
    normalized[0]["1"] * 0.2 + normalized[1]["1"] * 0.4);
  for (const miss15 of [0, 0.03, 0.05, 0.1]) for (const miss20 of [0, 0.02, 0.08, 0.1]) {
    for (const fraction of [0, 0.25, 0.5, 1]) {
      const p = laneProbabilities([15, 20], { miss15, miss20, both: fraction * Math.min(miss15, miss20) });
      const num = paths.reduce((total, { zeroCost: [a, b] }, i) => total + p[i] * (a["1"] * 0.2 + b["1"] * 0.4), 0);
      const denom = paths.reduce((total, { units }, i) => total + p[i] * units, 0);
      assert.ok(num / denom >= Math.min(...raw) - 1e-10 && num / denom <= Math.max(...raw) + 1e-10);
    }
  }
  assert.ok(result.filter(({ restoredRound }) => restoredRound)
    .every(({ normalized }) => normalized.every((lane) => Object.values(lane).every((value) => value === 0))));
});
