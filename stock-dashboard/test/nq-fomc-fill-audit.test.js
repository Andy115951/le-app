const assert = require("node:assert/strict");
const test = require("node:test");
const { amountMatchedRotations, auditFomcFillLane, extraSleevePath } = require("../lib/nq-fomc-fill-audit");

test("matched alternatives move the same amount and never use another event or calendar year", () => {
  const plan = ["2030-01-01", "2030-02-01", "2030-03-01", "2030-04-01", "2031-01-01"].map((date) => ({ date }));
  const r = amountMatchedRotations(plan, [100, 100, 250, 100, 100], new Set(["2030-01-01", "2030-04-01"]));
  assert.deepEqual(r.selected, [100, 0, 0, 100, 0]);
  assert.deepEqual(r.alternatives, []);
  const movable = amountMatchedRotations(plan, [100, 100, 250, 100, 100], new Set(["2030-01-01"]));
  assert.deepEqual(movable.alternatives, [[0, 100, 0, 0, 0], [0, 0, 0, 100, 0]]);
});

test("a scheduled event can first matter after funding when the queue has headroom", () => {
  const plan = [40, 200, 200, 200].map((headroom, i) => ({
    i, date: `2030-01-0${i + 1}`, nav: i === 3 ? 8 : 10,
    grossCents: 200, minOrderCents: 10, headroom, deposit: i === 0
  }));
  const r = auditFomcFillLane(plan, { budgetCents: 400, ordinaryCents: 160, purchaseFeeBps: 0 }, new Set([plan[2].date]));
  assert.equal(r.policies.arrivalOnly.holdDays, 0);
  assert.equal(r.policies.anyEarliestFill.holdDays, 1);
  assert.equal(r.triggersAfterArrival, 1);
  assert.equal(r.policies.anyEarliestFill.movedCents, 40);
  assert.equal(r.policies.anyEarliestFill.worstCancelOneHoldPercent, 0);
  assert.ok(r.risk.anyEarliestFill.drawdownImprovementPoints > 0);
  assert.equal(r.risk.worstCancelOneHoldDrawdownImprovementPoints, 0);
  assert.equal(r.risk.anyEarliestFill.touchedSessionMeanReturnDeltaPoints, 0);
});

test("new capital does not erase a drawdown and cash counts in both ledgers", () => {
  const plan = [{ nav: 10, deposit: true }, { nav: 8 }, { nav: 8, deposit: true }];
  const protocol = { budgetCents: 100, purchaseFeeBps: 0 };
  const baseline = [100, 0, 100];
  const earliest = extraSleevePath(plan, protocol, baseline, baseline, 0);
  assert.ok(Math.abs(earliest.maxDrawdownPercent - 20) < 1e-8);
  assert.equal(earliest.value, 180);
  const held = extraSleevePath(plan, protocol, baseline, [0, 100, 100], 0);
  assert.equal(held.maxDrawdownPercent, 0);
  assert.equal(held.value, 200);
  assert.throws(() => extraSleevePath(plan, protocol, baseline, [101, 0, 99], 0), /unfunded principal/);
});
