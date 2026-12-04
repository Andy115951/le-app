const assert = require("node:assert/strict");
const test = require("node:test");
const { prepareRoundOptions, concreteScenario, worstRoundScenario, fitRoundProfiles } = require("../lib/top-up-round-miss-profiles");
const { expectedScenarios } = require("../lib/top-up-expected-delay-profile");
const { profileCeiling } = require("../lib/top-up-release-delay-profile");

const stage = (gain, alternate = 0) => ({ earliest: 0, 1: gain, 2: alternate, 3: 0, 4: 0, 5: 0 });
const round = (episode, gain1, gain2, units = [1, 1]) => ({
  episode, entries: [episode], stages: [15], lanes: [
    { units: units[0], zeroCost: [stage(gain1, gain2), stage(0)], missedDates: [] },
    { units: units[1], zeroCost: [stage(0), stage(0)], missedDates: [episode] }
  ]
});
const weights = [{ 1: 1 }, { earliest: 1 }];

test("round-specific misses can hit profitable rounds without offsetting losing rounds", () => {
  const rounds = [round("2030-01-02", 6, -2), round("2030-03-01", -4, 3)];
  const uniform = expectedScenarios("sample", rounds, 0.25, "zeroCost", false);
  const bound = worstRoundScenario(prepareRoundOptions("sample", rounds, 0.25, "zeroCost", false), weights);
  assert.equal(Math.min(...uniform.map(({ normalized }) => normalized[0]["1"])), 0.75);
  assert.equal(bound.upperPercent, 0.25);
  assert.equal(bound.lowerPercent, 0.25);
  assert.deepEqual(bound.scenario.ratesByEpisode.map(({ miss15 }) => miss15), [0.25, 0]);
});

test("cut generation matches enumerating all cutoff vertices with varying baseline units", () => {
  const rounds = [round("2030-01-02", 5, -3, [2, 7]), round("2030-03-01", -3, 6, [4, 1])];
  for (const restore of [false, true]) {
    const search = prepareRoundOptions("sample", rounds, 0.25, "zeroCost", restore);
    const rows = search.items[0].options.flatMap((_, a) => search.items[1].options.flatMap((__, b) =>
      [-1, ...(restore ? [0, 1] : [])].map((i) => concreteScenario(search, [a, b], i))));
    for (const weight of [weights, [{ 1: 0.2, 2: 0.8 }, { earliest: 1 }]]) {
      const exact = Math.min(...rows.map(({ normalized }) => (weight[0][1] ?? 0) * normalized[0]["1"] +
        (weight[0][2] ?? 0) * normalized[0]["2"]));
      const bounded = worstRoundScenario(search, weight);
      assert.ok(bounded.lowerPercent <= exact + 1e-10 && bounded.upperPercent >= exact - 1e-10);
      assert.ok(bounded.upperPercent - bounded.lowerPercent <= 1e-10);
    }
    const brute = profileCeiling(rows, true).upperPercent;
    const solved = fitRoundProfiles([search]);
    assert.equal(solved.status, "certified_to_tolerance");
    assert.ok(Math.abs(solved.lowerPercent - brute) < 1e-7);
    assert.ok(Math.abs(solved.upperPercent - brute) < 1e-7);
  }
});
