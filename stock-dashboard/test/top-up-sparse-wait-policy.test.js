const assert = require("node:assert/strict");
const test = require("node:test");
const { fitSparseWaitPolicy, sparseDecision, pacedChoices, monitoredChoices, scoreMonitor } = require("../lib/top-up-sparse-wait-policy");

const training = (byYear) => byYear.flatMap((edge, year) => Array.from({ length: 50 }, (_, i) => ({
  date: new Date(Date.UTC(2030 + year, 0, i + 1)).toISOString().slice(0, 10), x: [i, 0, 0, 0],
  y: [0, -5, i >= 41 ? edge : -5, -5]
})));

test("threshold fits are sparse in training and the robust rule rejects a single-year gain", () => {
  const fixed = fitSparseWaitPolicy(training([1, 1, 1]), [0, 1, 3, 5]);
  assert.equal(fixed.testedCandidates, 48);
  assert.equal(fixed.robustRule.feature, "return5");
  assert.equal(fixed.robustRule.share, 0.2);
  assert.equal(fixed.robustRule.threshold, 40);
  assert.equal(fixed.robustRule.trainingWaits, 27);
  assert.equal(sparseDecision(fixed.robustRule)([40]), 0);
  assert.equal(sparseDecision(fixed.robustRule)([41]), 3);
  const concentrated = fitSparseWaitPolicy(training([3, -1, -1]), [0, 1, 3, 5]);
  assert.equal(concentrated.meanRule.lag, 3);
  assert.equal(concentrated.robustRule, null);
});

test("waiting allowance uses elapsed days only and counts unscored requests too", () => {
  const fit = { featureIndex: 0, threshold: 0, direction: "high", lag: 3, share: 0.1 };
  const stream = Array.from({ length: 24 }, (_, i) => ({ i, x: [1] }));
  const get = pacedChoices(fit, stream);
  assert.deepEqual(stream.filter(({ x, i }) => get(x, i) > 0).map(({ i }) => i), [9, 19]);
  assert.equal(get([1], 10), 0);
  assert.throws(() => get([1], 25), /declared dealing timeline/);
  const online = sparseDecision(fit, true);
  let used = 0;
  for (const { x, i } of stream) {
    used += Number(online(x, i) > 0);
    assert.ok(used <= Math.floor(0.1 * (i + 1)));
  }
  assert.throws(() => online([1], 14), /increasing dealing-day/);
});

test("monitor admits only past matured shadow outcomes and can turn off after a loss becomes available", () => {
  const fit = { featureIndex: 0, threshold: 0, direction: "high", lag: 3 };
  const cases = [0, 1, 32, 33, 63, 64, 86, 87, 109, 110];
  const timeline = Array.from({ length: 111 }, (_, i) => ({ i, x: [cases.includes(i) ? 1 : -1] }));
  const priced = cases.map((i) => ({ i, date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10),
    y: [0, 0, i === 87 ? -1 : 0.1] }));
  const decisions = monitoredChoices(fit, timeline, priced, [0, 1, 3]);
  assert.equal(decisions.choose(null, 64), 0);
  assert.equal(decisions.choose(null, 86), 0);
  assert.equal(decisions.choose(null, 87), 3);
  assert.equal(decisions.choose(null, 109), 3);
  assert.equal(decisions.choose(null, 110), 0);
  assert.ok(decisions.blockedForCoverage > 0);
  assert.ok(decisions.blockedForEdge > 0);
  assert.throws(() => monitoredChoices(fit, [...timeline].reverse(), priced, [0, 1, 3]), /increasing dealing-day/);
});

test("warm calibration seeds the gate but is not included in the test score or coverage diagnostics", () => {
  const lags = [0, 3], fit = { featureIndex: 0, threshold: 0, direction: "high", lag: 3 };
  const date = (i) => new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10);
  const indices = [0, 1, 32, 33, 63, 64];
  const warm = { timeline: Array.from({ length: 100 }, (_, i) => ({ i, x: [indices.includes(i) ? 1 : -1] })),
    lots: indices.map((i) => ({ i, date: date(i), y: [0, 0.2] })) };
  const timeline = [{ i: 0, x: [1] }];
  const lots = [{ i: 0, date: date(100), x: [1], y: [0, -0.3] }];
  const score = (rows, choose) => ({ edge: rows[0].y[lags.indexOf(choose(rows[0].x, rows[0].i))] });
  assert.deepEqual(scoreMonitor(fit, lots, timeline, lags, score), { edge: 0, timed: 0, blockedForCoverage: 1, blockedForEdge: 0 });
  assert.deepEqual(scoreMonitor(fit, lots, timeline, lags, score, { warm }), { edge: -0.3, timed: 1, blockedForCoverage: 0, blockedForEdge: 0 });
  assert.deepEqual(scoreMonitor(fit, lots, timeline, lags, score, { warm, maxAgeDays: 30 }),
    { edge: 0, timed: 0, blockedForCoverage: 1, blockedForEdge: 0 });
});
