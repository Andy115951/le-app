const assert = require("node:assert/strict");
const test = require("node:test");
const { vetoSamples, fitWaitVeto, evaluateWaitVeto, replayWaitVeto } = require("../lib/top-up-short-wait-veto");

const stateSample = (state, edges, episodes = [1, 2, 3]) => edges.flatMap((edge, i) => Array.from({ length: 12 }, (_, j) => ({
  state, edge, lag: 1, episode: episodes[i] && `cycle-${episodes[i]}`,
  date: new Date(Date.UTC(2030 + i, 0, j + 1)).toISOString().slice(0, 10)
})));

test("an annual average can lead despite a failing omission, and a single deep episode cannot grant permission", () => {
  const rules = fitWaitVeto([
    ...stateSample("down:shallow", [0.6, -0.1, -0.1]),
    ...stateSample("down:deep", [0.1, 0.2, 0.3], [1, 1, 1]),
    ...stateSample("notDown:deep", [-0.1, 0.15, 0.15])
  ]);
  assert.equal(rules["down:shallow"].pooledAllow, true);
  assert.equal(rules["down:shallow"].yearAllow, true);
  assert.equal(rules["down:shallow"].allow, false);
  assert.equal(rules["down:deep"].episodes, 1);
  assert.equal(rules["down:deep"].allow, false);
  assert.equal(rules["notDown:deep"].allow, true);
});

test("held-out actions can only retain waits or revert to earliest, and phase numbering uses the original index", () => {
  const rules = fitWaitVeto(stateSample("notDown:deep", [0.1, 0.2, 0.3]));
  const report = evaluateWaitVeto([
    { state: "notDown:deep", i: 0, lag: 4, edge: 0.4 },
    { state: "notDown:deep", i: 23, lag: 0, edge: 0 },
    { state: "down:deep", i: 24, lag: 1, edge: -0.7 }
  ], rules);
  assert.equal(report.all.parentWaits, 2);
  assert.equal(report.all.policies.allow.waits, 1);
  assert.equal(report.all.policies.allow.meanEdgeVsEarliestPercent, 0.4 / 3);
  assert.equal(report.all.policies.allow.worstCancelOneWaitPercent, 0);
  assert.equal(report.all.policies.allow.phases, 2);
});

test("calibration ignores arrivals whose day-22 mark is in the next year, and evaluation cannot overlap calibration", () => {
  const protocol = { budgetCents: 400, reservePercent: 50, purchaseFeeBps: 0, waitSessions: 22 };
  const build = (year) => Array.from({ length: 50 }, (_, i) => ({
    date: new Date(Date.UTC(year, 11, 1 + i)).toISOString().slice(0, 10), nav: 100 + i,
    netCapacityCents: 400, minOrderCents: 100
  }));
  const training = build(2030);
  const args = { direction: () => "down", depthAt: () => ({ band: "under10" }), decide: () => 1, protocol };
  assert.equal(vetoSamples({ ...args, days: training }).length, 28);
  assert.equal(vetoSamples({ ...args, days: training, excludeYearCrossings: true }).length, 9);
  assert.throws(() => replayWaitVeto({ ...args, parentTrainMark: "2029-11-01", calibration: training,
    evaluation: { overlap: training } }), /disjoint parent training/);
  const tested = replayWaitVeto({ ...args, parentTrainMark: "2029-11-01", calibration: training,
    evaluation: { next: build(2031) } });
  assert.equal(tested.rules["down:shallow"].dates, 9);
  assert.equal(tested.evaluation.next.all.lots, 28);
});
