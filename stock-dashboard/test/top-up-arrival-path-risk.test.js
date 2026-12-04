const assert = require("node:assert/strict");
const test = require("node:test");
const { replayArrivalPath, compareFixedRiskEnvelope } = require("../lib/top-up-arrival-path-risk");
const { replaySingleRelease } = require("../lib/qdii-southern-entry-attribution");

const protocol = { budgetCents: 400, waitSessions: 22, reservePercent: 50, purchaseFeeBps: 0 };
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8);

test("the arrival path includes unspent cash and distinguishes the early low from a later loss", () => {
  const days = Array.from({ length: 23 }, (_, i) => ({
    nav: i === 1 ? 80 : i === 10 ? 60 : 100, netCapacityCents: 400, minOrderCents: 100
  }));
  const score = (lag) => replayArrivalPath(days, lag, protocol, replaySingleRelease(days, lag, protocol));
  const early = score(0), one = score(1);
  close(early.earlyLowPercent, -20);
  close(early.fullLowPercent, -40);
  close(one.earlyLowPercent, -10);
  close(one.fullLowPercent, -32.5);
  close(one.terminalPercent, 12.5);
  assert.throws(() => replayArrivalPath(days, 1, protocol, { investedCents: 400, valueCents: 410 }), /reconcile/);
  assert.throws(() => replayArrivalPath(days, -1, protocol, {}), /release by day five/);
});

test("the hindsight comparator chooses the least costly mixture at the same mean loss reduction", () => {
  const fixed = [{ policy: "earliest", risk: 0, terminal: 0 }, { policy: "fixedOne", risk: 0.1, terminal: -0.02 },
    { policy: "fixedFive", risk: 0.3, terminal: -0.1 }];
  const result = compareFixedRiskEnvelope({ risk: 0.2, terminal: -0.04 }, fixed);
  assert.deepEqual(result.policies, ["fixedOne", "fixedFive"]);
  close(result.higherRiskReductionWeight, 0.5);
  close(result.signalMinusFixedTerminalPoints, 0.02);
  assert.equal(compareFixedRiskEnvelope({ risk: 0.31, terminal: 0 }, fixed), null);
});
