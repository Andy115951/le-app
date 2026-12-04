const assert = require("node:assert/strict");
const { test } = require("node:test");
const { cutoffWeights, expectedAccess, oneAdverseMiss, exactMissBudget, auditCutoffReliability, auditCutoffEnvelope } =
  require("../lib/top-up-review-stage-cutoff-reliability");

const row = (edges, units) => ({ lanes: edges.map((rule) => ({ rule })), laneBaselineUnits: units });

test("assumed access weights distinguish separate misses from synchronized misses", () => {
  assert.deepEqual(cutoffWeights(4, 0.25, false), [0.5625, 0.1875, 0.1875, 0.0625]);
  assert.deepEqual(cutoffWeights(4, 0.25, true), [0.75, 0, 0, 0.25]);
  assert.throws(() => cutoffWeights(5, 0.25, true), /cutoff lanes/);
  const r = row([2, null, 4, -2], [10, 5, 5, 5]);
  assert.equal(expectedAccess([r], "rule", 0, false).percent, 2);
  assert.equal(expectedAccess([r], "rule", 0.5, false).status, "unsettled_rule");
  const sync = expectedAccess([r], "rule", 0.5, true);
  assert.equal(sync.percent, 2 / 3);
  assert.equal(sync.oneRoundRestoredPercent, 0);
  assert.ok(Math.abs(sync.earliestAllTimelyVsThisAccessPercent - 100 / 3) < 1e-10);
});

test("single adverse miss counts missed reviews rather than whole two-review rounds", () => {
  const rows = [row([4, 0, 4, -100], [10, 5, 5, 5]), row([2, -2], [10, 20])];
  const r = oneAdverseMiss(rows, "rule");
  assert.equal(r.percent, 0);
  assert.equal(r.oneRoundRestoredPercent, -40 / 30);
});

test("two-miss budget enumerates both misses in the same round and shows the reversion witness", () => {
  const rows = [
    { ...row([4, 0, 4, -100], [10, 5, 5, 5]), episode: "A", entries: ["first", "second"] },
    { ...row([2, -2], [10, 20]), episode: "B", entries: ["third"] }
  ];
  const one = exactMissBudget(rows, "rule", 1);
  assert.equal(one.oneRoundRestoredPercent, oneAdverseMiss(rows, "rule").oneRoundRestoredPercent);
  const two = exactMissBudget(rows, "rule", 2);
  assert.equal(two.pathsTested, 7);
  assert.equal(two.percent, -32);
  assert.equal(two.oneRoundRestoredPercent, -500 / 15);
  assert.deepEqual(two.witness, { misses: [{ episode: "A", entries: ["first", "second"] }], restoredEpisode: "B" });
});

test("cutoff sensitivity fits on old samples and keeps terminal gains separate from execution", () => {
  const record = (episode, edge) => ({
    status: "matched", episode, reviewIdentity: `15:${episode}`, stages: [15], entries: [episode],
    mark: `${episode}-mark`, laneBaselineUnits: [1, 1, 1, 1], fundedPrincipalCents: 100,
    lanes: Array.from({ length: 4 }, () => ({ "fixed:0:0:0:0": 0 })),
    fillSignalPaths: [0, 1].map(() => ({ earliest: { edgePercent: 0 }, rule: { edgePercent: edge } }))
  });
  const result = auditCutoffReliability([record("earlier", 1)], { test: [record("later", -2)] }, ["rule"]);
  const check = result.expected.independent[10];
  assert.equal(check.fitted.unguarded.rule, "rule");
  assert.equal(check.fitted.guarded.rule, "fixed:0:0");
  assert.equal(check.rules.rule.test.percent, -2);
  assert.equal(check.rules.rule.test.earliestAllTimelyVsThisAccessPercent, 0);
});

test("budget envelope freezes the earlier winner and treats a missing two-miss settlement as infeasible", () => {
  const record = (episode, edges) => ({
    status: "matched", episode, reviewIdentity: `15:${episode}|20:${episode}`, stages: [15, 20],
    entries: [`${episode}:first`, `${episode}:second`], mark: `${episode}-mark`,
    laneBaselineUnits: Array(8).fill(1), fundedPrincipalCents: 200,
    lanes: Array.from({ length: 8 }, () => ({ "fixed:0:0:0:0": 0 })),
    fillSignalPaths: edges.map((edge) => ({ earliest: { edgePercent: 0 },
      rule: { edgePercent: edge, unsettledCents: edge === null ? 1 : 0 },
      alternative: { edgePercent: episode === "test" ? 1 : -1 } }))
  });
  const result = auditCutoffEnvelope([record("train", [2, 2, 2, 2])],
    { "native/fund": [record("test", [2, 2, 2, null])], "native/index": [record("proxy", [-1, -1, -1, -1])] },
    ["rule", "alternative"]);
  assert.equal(result.candidates, 3);
  const stress = result.budgets[1].unguarded;
  assert.equal(stress.fitted.pick.rule, "rule");
  assert.equal(stress.fitted.atTrainingBudget["native/fund"].percent, 2);
  assert.equal(stress.fitted.ifTwoMisses["native/fund"].status, "unsettled_rule");
  assert.equal(result.budgets[2].unguarded.hindsight.onlyFunds.rule, "alternative");
  assert.equal(result.budgets[2].unguarded.hindsight.all.rule, "fixed:0:0");
  assert.equal(result.budgets[2].guarded.hindsight.onlyFunds.rule, "fixed:0:0");
});
