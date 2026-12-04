const test = require("node:test");
const assert = require("node:assert/strict");
const { fitStoppingRule, releaseLag, replayStoppingRule, walkForwardGate, scoreWalkForward } = require("../lib/top-up-sequential-stop");

const drop = ["down", "down", "down", "down", "down"];
const recover = ["down", "notDown", "notDown", "notDown", "notDown"];
const sample = (count, active, values) => Array.from({ length: count }, () => ({ active, values }));

test("the next checkpoint can change the learned release day without changing arrival state", () => {
  const model = fitStoppingRule([
    ...sample(12, drop, [100, 99, 125, 90, 90, 90]),
    ...sample(12, recover, [100, 111, 98, 90, 90, 90])
  ]);
  assert.equal(releaseLag(drop, model.rules), 2);
  assert.equal(releaseLag(recover, model.rules), 1);
  assert.equal(model.atArrival.down.lag, 2);
  assert.equal(model.pooled.lag, 2);
});

test("a sparse or tied group releases rather than waiting, with a five-day hard cap", () => {
  const sparse = fitStoppingRule(sample(11, drop, [100, 101, 102, 103, 104, 105]));
  assert.equal(releaseLag(drop, sparse.rules), 0);
  assert.equal(sparse.rules[0].down.trainContinuationEdgePercent, null);
  assert.equal(releaseLag(drop, fitStoppingRule(sample(12, drop, [100, 100, 100, 100, 100, 100])).rules), 0);
  assert.equal(releaseLag(drop, fitStoppingRule(sample(12, drop, [100, 101, 102, 103, 104, 105])).rules), 5);
});

const protocol = { budgetCents: 400, reservePercent: 50, purchaseFeeBps: 0 };
function block(year, goodWait) {
  const vals = goodWait ? [10, 11, 5, 12, 12, 12] : [10, 11, 12, 4, 4, 4];
  return Array.from({ length: 72 }, (_, i) => ({ i, date: new Date(Date.UTC(year, 0, i + 1)).toISOString().slice(0, 10),
    deposit: i % 6 === 0, nav: vals[i % 6], headroom: 400 }));
}

test("evaluation prices change the measured edge, not trained rules or executed release dates", () => {
  const train = block(2030, true);
  const result = replayStoppingRule(train, { favorable: block(2031, true), unfavorable: block(2031, false) }, () => "down", protocol);
  const { favorable, unfavorable } = result.evaluations;
  assert.equal(favorable.lots, 12);
  assert.equal(favorable.principalCents, 4800);
  assert.equal(favorable.principalCents, unfavorable.principalCents);
  assert.deepEqual(favorable.policies.sequential.lagCounts, [0, 0, 12, 0, 0, 0]);
  assert.deepEqual(favorable.policies.sequential.lagCounts, unfavorable.policies.sequential.lagCounts);
  assert.ok(favorable.policies.sequential.edgeVsEarliestPercent > 0);
  assert.ok(unfavorable.policies.sequential.edgeVsEarliestPercent < 0);
  assert.ok(favorable.worstCancelOneWaitPercent < favorable.policies.sequential.edgeVsEarliestPercent);
  assert.ok(unfavorable.policies.hindsightCeiling.edgeVsEarliestPercent > 0);
  assert.throws(() => replayStoppingRule(train, { invalid: train }, () => "down", protocol), /must precede/);
});

test("do not score a release window that cannot fully invest before the next deposit", () => {
  const train = block(2030, true);
  const blocked = block(2031, true).map((row) => ({ ...row, headroom: row.i % 6 === 5 ? 0 : row.headroom }));
  const report = replayStoppingRule(train, { blocked }, () => "down", protocol);
  assert.equal(report.evaluations.blocked.status, "unproven_lot_independence");
  assert.equal(report.evaluations.blocked.policies, undefined);
});

test("two positive review blocks are necessary, and the stricter gate requires both to survive one cancelled wait", () => {
  const checked = (edge, omission) => ({ status: "priced", policies: { sequential: { edgeVsEarliestPercent: edge } },
    worstCancelOneWaitPercent: omission });
  const win = checked(0.15, 0.05);
  assert.deepEqual(walkForwardGate([win]), { positive: false, robust: false });
  assert.deepEqual(walkForwardGate([win, checked(0, null)]), { positive: false, robust: false });
  assert.deepEqual(walkForwardGate([win, checked(0.15, -0.01)]), { positive: true, robust: false });
  assert.deepEqual(walkForwardGate([win, win]), { positive: true, robust: true });
});

test("gates change release dates only, and future-dated epochs cannot score a deposit", () => {
  const plan = block(2031, true);
  const rules = fitStoppingRule(sample(12, drop, [100, 98, 120, 97, 96, 95])).rules;
  const epoch = { verifiedThrough: "2030-12-31", rules, gate: { positive: true, robust: false } };
  const result = scoreWalkForward(plan, () => "down", protocol, { 2031: epoch });
  assert.equal(result.principalCents, 4800);
  assert.deepEqual(result.policies.ungated, result.policies.gated);
  assert.ok(result.policies.gated.edgeVsEarliestPercent > 0);
  assert.deepEqual(result.policies.robust, { waits: 0, edgeVsEarliestPercent: 0 });
  assert.throws(() => scoreWalkForward(plan, () => "down", protocol, { 2031: { ...epoch, verifiedThrough: "2031-01-01" } }),
    /previously verified/);
});
