const assert = require("node:assert/strict");
const test = require("node:test");
const { releaseCents, queueSplit, routedQueueSplit, queueLane, selectQueueMenu } = require("../lib/qdii-review-delay-queue-walk");

const rows = (count, headroom = 200, marks = []) => Array.from({ length: count }, (_, i) =>
  ({ headroom, minOrderCents: 100, nav: marks[i] ?? 1 }));
const earliest = [{ earliest: 1 }, { earliest: 1 }];
const halfDay = [{ earliest: 0.5, 1: 0.5 }, { earliest: 1 }];
const onTime = { index: 0, stage: 15, missed: false };

test("fractional split rounding is deterministic and missed cutoffs revert in the same shared queue", () => {
  assert.deepEqual(releaseCents(11, { earliest: 0.5, 1: 0.5 }).map(({ lag, cents }) => [lag, cents]), [[0, 6], [1, 5]]);
  assert.throws(() => releaseCents(11, { 1: 0.5 }), /full stage principal/);
  const receipts = [{ ...onTime, index: 1, missed: true }, { index: 1, stage: 20, missed: false }];
  assert.deepEqual(queueSplit(rows(5), receipts, 300, [{ 5: 1 }, { 2: 1 }]), [0, 200, 100, 200, 100]);
});

test("paper delay inside an existing queue neither moves cents nor earns a timing payoff", () => {
  const span = rows(5, 200, [1, 0.8, 1.2, 1.4, 1]);
  const arrivals = [onTime];
  const baseline = queueSplit(span, arrivals, 800, earliest);
  const lane = { span, arrivals, baseline, units: baseline.reduce((sum, cents, i) => sum + cents / span[i].nav, 0), principal: 800 };
  const result = queueLane(lane, 800, halfDay);
  assert.equal(result.movedCents, 0);
  assert.equal(result.extraDays, 0);
  assert.equal(result.gain, 0);
  assert.equal(queueLane(lane, 800, [{ 4: 1 }, earliest[1]]), null);
});

test("only actual shifted cents incur the modeled premium", () => {
  const span = rows(3, 500, [1, 0.8, 1]);
  const lane = { span, arrivals: [onTime], baseline: [400, 0, 0], principal: 400, units: 400 };
  const { gain, movedCents, extraDays } = queueLane(lane, 400, halfDay);
  assert.equal(movedCents, 200);
  assert.equal(extraDays, 0.5);
  assert.ok(Math.abs(gain / lane.units - (12.5 - 100 * 250 / 400 * 10 / 10010)) < 1e-10);
});

test("joint selection uses only named earlier rounds and requires a gain in the weakest capacity", () => {
  const point = (episode, gain) => ({ episode, timely: { movedCents: 0, extraDays: 0 },
    options: [{ rates: {}, units: 1, gain: [{ ready: gain }, { ready: 0 }] }] });
  const panel = (name, gains) => ({ name, candidates: Array.from({ length: 121 }, (_, i) =>
    gains.map((gain, j) => point(String(j), i === 1 ? gain : 0))) });
  const narrow = panel("narrow", [2, 1, -99]);
  const wide = panel("wide", [1, 0, -99]);
  const chosen = selectQueueMenu([narrow, wide], [0, 1], false);
  assert.deepEqual(chosen, { index: 1, edge: 0.5, eligibleMenu: 121 });
  assert.deepEqual(selectQueueMenu([narrow, panel("wide", [1, 0, 99])], [0, 1], false), chosen);
  assert.deepEqual(selectQueueMenu([narrow, wide], [0, 1], true), { index: 0, edge: 0, eligibleMenu: 121 });
  assert.equal(selectQueueMenu([narrow, panel("wide", [-3, 1, 99])], [0, 1], false).index, 0);
});

test("known-room routing distinguishes full from partial capacity and ignores future terms", () => {
  const partial = rows(3, 200);
  const largerTomorrow = partial.map((row, i) => i === 1 ? { ...row, headroom: 500 } : row);
  const weights = [{ 2: 1 }, earliest[1]];
  assert.deepEqual(routedQueueSplit(partial, [onTime], 300, weights, "full"), [200, 100, 0]);
  assert.deepEqual(routedQueueSplit(largerTomorrow, [onTime], 300, weights, "full"), [200, 100, 0]);
  assert.deepEqual(routedQueueSplit(partial, [onTime], 300, weights, "partial"), [0, 0, 200]);
  assert.deepEqual(routedQueueSplit(partial, [{ ...onTime, missed: true }], 300, weights, "partial"), [200, 100, 0]);
});

test("preserving today's fill respects same-day priority and can delay only the queued balance", () => {
  const span = rows(4, 500);
  const receipts = [onTime, { ...onTime, stage: 20 }];
  const weights = [{ 2: 1 }, { 2: 1 }];
  const baseline = queueSplit(span, receipts, 300, earliest);
  assert.deepEqual(baseline, [500, 100, 0, 0]);
  assert.deepEqual(routedQueueSplit(span, receipts, 300, weights, "preserve"), [500, 0, 100, 0]);
  assert.deepEqual(routedQueueSplit(rows(4, 600), receipts, 300, weights, "preserve"), [600, 0, 0, 0]);
});
