const assert = require("node:assert/strict");
const test = require("node:test");
const { orderedFundFolds, walkFundProfiles } = require("../lib/qdii-review-delay-walk");

const stage = (gain = 0) => ({ earliest: 0, 1: gain, 2: 0, 3: 0, 4: 0, 5: 0 });
const round = (episode, mark, gain, units = 1) => ({ episode, mark, entries: [episode], stages: [15], lanes: [
  { units, missedDates: [], tenBps: [stage(gain), stage()] },
  { units, missedDates: [episode], tenBps: [stage(), stage()] }
] });

test("every fund's latest mark must strictly clear the publication buffer before the new round", () => {
  const jan = round("2030-01-01", "2030-01-05", 2);
  const feb = round("2030-02-20", "2030-03-05", 2);
  const mar = round("2030-03-20", "2030-04-01", 2);
  const panels = { common: [jan, feb, mar], native: [jan, { ...feb, mark: "2030-03-06" }, mar] };
  assert.deepEqual(orderedFundFolds(panels)[2], { episode: mar.episode, visibleBefore: "2030-03-06", indices: [0] });
  const earlyMark = { ...panels, native: [jan, feb, mar] };
  assert.deepEqual(orderedFundFolds(earlyMark)[2].indices, [0, 1]);
  assert.throws(() => orderedFundFolds({ ...earlyMark, native: [jan, mar, feb] }), /ordered, matched/);
});

test("future repricing changes the test, not its previously frozen rule", () => {
  const a = round("2030-01-02", "2030-02-02", 2);
  const b = round("2030-03-02", "2030-04-02", 3);
  const c = round("2030-05-02", "2030-06-02", 4, 2);
  const d = round("2030-07-02", "2030-08-02", -1, 3);
  const opts = { minTraining: 2, cap: 0, basis: "tenBps", restoreInTraining: false };
  const base = walkFundProfiles({ sample: [a, b, c, d] }, opts);
  const changed = walkFundProfiles({ sample: [a, b, round(c.episode, c.mark, -100, 2), d] }, opts);
  assert.equal(base.eligibleTestRounds, 2);
  assert.deepEqual(base.folds[2].weights, [{ 1: 1 }, { earliest: 1 }]);
  assert.deepEqual(base.folds[2].weights, changed.folds[2].weights);
  assert.notDeepEqual(base.folds[2].onThisRound, changed.folds[2].onThisRound);
  assert.equal(base.onlyFitted.sample.lowerPercent, 3 / 5);
  assert.equal(base.onlyFittedWithOneRestored.sample.lowerPercent, -1 / 5);
  assert.equal(base.onlyFittedWithOneRestored.sample.restoredRound, c.episode);
  assert.equal(base.includingEarliestFallbacks.sample.lowerPercent, 3 / 7);
});

test("the older training supplement cannot activate an earlier test or enter another fund's panel", () => {
  const a = round("2030-01-02", "2030-02-02", 2);
  const b = round("2030-03-02", "2030-04-02", 3);
  const c = round("2030-05-02", "2030-06-02", 4);
  const old = round("2029-09-02", "2029-10-02", -15);
  const profiles = { cathay: [a, b, c], guangfa: [a, b, c] };
  const opts = { minTraining: 2, cap: 0, basis: "tenBps", restoreInTraining: false };
  const base = walkFundProfiles(profiles, opts);
  const extra = walkFundProfiles(profiles, { ...opts, olderByPanel: { cathay: [old] } });
  assert.deepEqual(base.folds.map(({ fitted }) => fitted), extra.folds.map(({ fitted }) => fitted));
  assert.deepEqual(extra.folds[2].earlierTrainingByPanel, { cathay: [old.episode] });
  assert.deepEqual(extra.folds[2].trainingEpisodes, base.folds[2].trainingEpisodes);
  assert.notDeepEqual(extra.folds[2].weights, base.folds[2].weights);
  const overlap = { ...old, mark: a.episode };
  assert.throws(() => walkFundProfiles(profiles, { ...opts, olderByPanel: { cathay: [overlap] } }), /precede the entire test roster/);
});
