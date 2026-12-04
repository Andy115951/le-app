const test = require("node:test");
const assert = require("node:assert/strict");
const { fitDiscreteCheckpoints, releaseAtCheckpoint } = require("../lib/top-up-day28-checkpoints");

const lags = [0, 1, 3, 5, 10, 22];
const node = { center: [0], scale: [1], intercepts: [0, 0], coefficients: [[0], [1]] };

test("checkpoint indices translate to the stated dealing day and cannot read past the release", () => {
  const rules = Array(5).fill(node);
  const snapshots = [[1], [1], [1], [-1], [1]];
  assert.equal(releaseAtCheckpoint(rules, snapshots, lags), 5);
  assert.equal(releaseAtCheckpoint(rules, [...snapshots.slice(0, 4), [-99]], lags), 5);
  assert.equal(releaseAtCheckpoint(rules, snapshots, lags, 0, true), 22);
});

test("the static control and cross-fitted checkpoints exclude the same cross-year labels", () => {
  const samples = Array.from({ length: 5 }, (_, i) => ({
    date: `${2015 + i}-01-15`, markDate: `${2015 + i}-02-28`, x: [0],
    y: [0, 0, 0, 0, 0, 1], snapshots: Array(5).fill([0])
  }));
  const crossing = { ...samples[0], date: "2019-12-15", markDate: "2020-02-01", y: [0, 200, 0, 0, 0, 0] };
  const fit = fitDiscreteCheckpoints([...samples, crossing], lags, [0, 0.1]);
  assert.equal(fit.completeLots, 5);
  assert.equal(fit.staticFit.trainingLots, 5);
  assert.equal(fit.removedCrossYearLots, 1);
  assert.equal(releaseAtCheckpoint(fit.rules[0.1], samples[0].snapshots, lags, 0.1), 22);
  assert.throws(() => fitDiscreteCheckpoints(samples, [0, 3, 1, 5, 10, 22], [0]), /ordered/);
});
