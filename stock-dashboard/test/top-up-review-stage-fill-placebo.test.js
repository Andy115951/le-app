const test = require("node:test");
const assert = require("node:assert/strict");
const { rankPlaceboForWindow, auditRankPlacebo } = require("../lib/top-up-review-stage-fill-placebo");
const { RV_MENU } = require("../lib/top-up-review-stage-fill-realized");

const id = "all:rise1:50:strict:high:1";
const gate = RV_MENU.find((rule) => rule.id === id);

function window(ranks) {
  return { span: [100, 125, 100].map((nav, i) => ({
    date: `2000-01-0${i + 2}`, priorCloseDate: `2000-01-0${i + 1}`,
    headroom: 10, minOrderCents: 1, nav, previousReturnPercent: 2,
    vxnRanks: { 1: ranks[i] }, nextCapacityFloor: { room: 10, minOrderCents: 1 }
  })), baseline: [4, 4, 0], receipts: new Set([0]) };
}

test("exact same-count path replays include both possible one-day waits and price their mean", () => {
  const result = rankPlaceboForWindow(window([99, 10]), gate, 0);
  assert.equal(result.schedules, 2);
  assert.equal(result.nominations, 1);
  assert.equal(result.atLeastAsGood, 2);
  assert.ok(Math.abs(result.placeboMean) < 1e-9);
  assert.ok(Math.abs(result.difference - (-5.55555555555556)) < 1e-9);
  assert.ok(Math.abs(result.placeboRangePercent - 11.11111111111111) < 1e-9);
});

test("one schedule is a tie without date-identification evidence", () => {
  const only = rankPlaceboForWindow(window([99, 99]), gate, 10);
  assert.equal(only.schedules, 1);
  assert.equal(only.difference, 0);
  assert.deepEqual(rankPlaceboForWindow(window([99]), gate, 10), { status: "missing_rank" });
  const path = Object.fromEntries(RV_MENU.filter(({ vxnGate, vxnLag }) => vxnGate === "high" && vxnLag === 1)
    .map(({ id: key }) => [key, only]));
  const view = auditRankPlacebo([{ episode: "fictional", rankPlacebos: [path] }], {}).calibration[id];
  assert.equal(view.matchedRounds, 1);
  assert.equal(view.roundsWithDistinctPlaceboPayoffs, 0);
});
