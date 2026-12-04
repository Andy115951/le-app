const test = require("node:test");
const assert = require("node:assert/strict");
const { buildPullbackLadder, priorDrawdowns } = require("../lib/top-up-pullback-ladder");

const dayMs = 86400000;
const dateAt = (from, i) => new Date(Date.parse(from) + i * dayMs).toISOString().slice(0, 10);
function fakeRows({ from = "2030-01-01", length = 150, cap = Infinity } = {}) {
  const market = Array.from({ length: 300 + length }, (_, i) => {
    const day = i - 300;
    const adjustedClose = day < 0 ? 100 : day < 3 ? 98 : day < 10 ? 94 : day < 14 ? 92 : day < 20 ? 89 : 97;
    return { date: dateAt(from, day), adjustedClose };
  });
  const rows = market.filter(({ date }) => date >= from).map(({ date, adjustedClose: nav }) =>
    ({ date, nav, minOrderCents: 100, headroom: cap }));
  return { from, market, rows };
}

test("the dealing date uses only previous closes and old prices leave the rolling peak", () => {
  const input = fakeRows();
  const depth = priorDrawdowns(input.rows, input.market);
  assert.deepEqual(depth.slice(0, 4).map((n) => Number(n.toFixed(2))), [0, 2, 2, 2]);
  assert.equal(Number(depth[4].toFixed(2)), 6);
  const shifted = input.market.map((row, i) => ({ ...row, adjustedClose: i === 0 ? 500 : 100 }));
  assert.equal(priorDrawdowns(input.rows, shifted)[0], 0);
});

test("retain the exact same principal, date, and reserves across shallow and deep arms", () => {
  const report = buildPullbackLadder(fakeRows());
  const lane = report.full.paydays[1];
  assert.deepEqual(report.levels, [5, 7.5, 10, 15, 20]);
  assert.equal(lane.earliest.invested, lane.months * 4000);
  for (const rule of Object.values(lane.policies)) {
    assert.equal(rule.investedCents, lane.principalCents);
    assert.equal(rule.immediateReviews + rule.reviewsAfterArrival + rule.deadlineFills, lane.months);
  }
  assert.ok(lane.policies[5].meanPlannedTailWait < lane.policies[10].meanPlannedTailWait);
  assert.equal(lane.policies[20].deadlineFills, lane.months);
  assert.equal(lane.policies[20].versusFixedPercent, 0);
  assert.equal(lane.policies[20].versusBlindPercent, null);
  const omit = report.blocks[0].paydays[1].policies[20];
  assert.equal(omit.cancelledSingleWaits, lane.months);
  assert.equal(typeof omit.worstSingleCancellation.versusEarliestPercent, "number");
});

test("fail closed when capacity prevents equal deployment or lookback is incomplete", () => {
  const blocked = buildPullbackLadder(fakeRows({ cap: 10 })).full.paydays[1];
  assert.equal(blocked.status, "unmatched_baseline");
  assert.equal(blocked.policies[5].versusEarliestPercent, null);
  const input = fakeRows();
  assert.throws(() => buildPullbackLadder({ ...input, market: input.market.slice(50) }), /252 prior closes/);
});
