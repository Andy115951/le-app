const assert = require("node:assert/strict");
const test = require("node:test");
const { worstShareExcess, maximumStressWeight, assessQuotaReliability, combineQuotaReliability } =
  require("../lib/top-up-depth-speed-quota-reliability");

const path = (...vertices) => ({ options: vertices.map(([edge, units]) =>
  ({ gain: [{ ready: edge }, { ready: 0 }], units })) });

test("matched baseline units still count when restoring an episode", () => {
  const rows = [path([2, 100], [3, 250]), path([4, 200], [1, 50])];
  assert.equal(worstShareExcess(rows, 0.01, false), 1);
  assert.equal(worstShareExcess(rows, 0.01, true), -2);
});

test("the break-even shock weight uses raw share differences and refuses a failing nominal rule", () => {
  assert.equal(maximumStressWeight(2, -6), 0.25);
  assert.equal(maximumStressWeight(1, 0.5), 1);
  assert.equal(maximumStressWeight(-1, 2), null);
  assert.equal(maximumStressWeight(0, 20, true), null);
  const rounds = [{ regular: path([2, 100]), shocks: [{ paths: path([-7, 100]) }] },
    { regular: path([4, 100]), shocks: [] }];
  const scores = assessQuotaReliability(rounds);
  assert.equal(scores.noRestoration[0], 2 / 3);
  assert.equal(scores.oneRestoration[0], 2 / 9);
  assert.equal(scores.oneRestoration[5], null);
  assert.equal(assessQuotaReliability([{ regular: path([1, 10]), shocks: [{ paths: null }] }]), null);
});

test("combine by policy and take the common threshold instead of selecting a different policy per panel", () => {
  const row = (id, maxStress) => ({ id, stage15: 25, stage20: 0, quotaReliability: {
    noRestoration: { 0: maxStress }, oneRestoration: { 0: maxStress }
  } });
  const score = combineQuotaReliability([[row("A", 0.8), row("B", 0.5)], [row("A", 0.1), row("B", 0.3)]]);
  assert.deepEqual(score.oneRestoration[0], { eligibleWaitPolicies: 2, best: "B", maxStressWeight: 0.3 });
  assert.equal(score.oneRestoration[5].best, null);
});
