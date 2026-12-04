const assert = require("node:assert/strict");
const test = require("node:test");
const { quotaAwareQueueSplit, queueSplit } = require("../lib/qdii-review-delay-queue-walk");
const { applyQuotaShock, stressOneShock, prepareQuotaShockPanel, quantifyAddedStress } = require("../lib/top-up-depth-speed-quota-shock");

test("same-day quota observations only release tranches that have already arrived", () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ headroom: 6000, minOrderCents: 100, quotaBelowReference: i === 1 }));
  const receipts = [{ index: 0, stage: 15 }, { index: 3, stage: 20 }];
  const weights = [{ 4: 1 }, { 2: 1 }];
  assert.deepEqual(quotaAwareQueueSplit(rows, receipts, 5000, weights), [0, 5000, 0, 0, 0, 5000, 0]);
  const normal = rows.map((row) => ({ ...row, quotaBelowReference: false }));
  assert.deepEqual(quotaAwareQueueSplit(normal, receipts, 5000, weights), queueSplit(normal, receipts, 5000, weights));
  const missed = receipts.map((receipt) => ({ ...receipt, missed: true }));
  assert.deepEqual(quotaAwareQueueSplit(rows, missed, 5000, weights), queueSplit(rows, missed, 5000, weights));
});

test("multi-day quota cuts recalculate ordinary DCA priority on both sides of the cut", () => {
  const rows = Array.from({ length: 4 }, (_, i) => ({ grossCents: 20000, minOrderCents: 100, deposit: i === 1 }));
  const result = applyQuotaShock(rows, { ordinaryCents: 16000 }, 1, 3, 5000);
  assert.deepEqual(result.map(({ headroom }) => headroom), [20000, 0, 0, 14000]);
  assert.deepEqual(result.map(({ quotaBelowReference }) => Boolean(quotaBelowReference)), [false, true, true, false]);
  assert.equal(rows[1].grossCents, 20000);
});

test("the worst matched shock is not treated as a coverage bound if another path is unpaired", () => {
  const item = (episode, gain) => ({ episode, options: [{ units: 100, rates: {}, gain: [{ ready: gain }, { ready: 0 }] }],
    timely: { movedCents: 0, extraDays: 0 } });
  const rows = [
    { episode: "A", regular: item("A", 1), shocks: [{ start: "x", stop: "y", paths: item("A", -1) }] },
    { episode: "B", regular: item("B", 1), shocks: [{ start: "p", stop: "q", paths: null }] }
  ];
  const result = stressOneShock("test", rows, true);
  assert.equal(result.nominal.lowerPercent, 0.005);
  assert.equal(result.weakestMatched.lowerPercent, -0.005);
  assert.deepEqual(result.weakestMatched.shock, { episode: "A", start: "x", stop: "y" });
  assert.equal(result.allScenariosComparable, false);
  assert.equal(result.unpaired, 1);
});

test("longer settlement retains the original shock schedule and only adds post-mark dealing days", () => {
  const days = Array.from({ length: 12 }, (_, i) => `2040-01-${String(i + 1).padStart(2, "0")}`);
  const [episode, trigger] = days;
  const round = { episode, entries: [days[2]], stages: [20], mark: days[5], status: "matched" };
  const panel = { rows: days.map((date) => ({ date, nav: 100 })), cases: [round] };
  const options = { panel, name: "fixture", lotCents: 20000, reducedCents: 5000, durationSessions: null,
    protocol: { ordinaryCents: 0 }, speed: { groupsInWeightOrder: ["20fast"] },
    age: () => 1, allocation: { "20fast": { earliest: 1 } }, signals: [{ date: trigger, episode, level: 20 }] };
  const [original] = prepareQuotaShockPanel(options);
  const [continued] = prepareQuotaShockPanel({ ...options, extraSessions: 4 });
  const [recovering] = prepareQuotaShockPanel({ ...options, extraSessions: 4, recoverAfterOriginalMark: true });
  assert.deepEqual(original.shocks.map(({ start }) => start), continued.shocks.map(({ start }) => start));
  assert.equal(continued.shocks[0].stop, days[9]);
  assert.equal(recovering.shocks[0].stop, round.mark);
  for (const long of [continued, recovering]) {
    assert.deepEqual(long.shocks[0].cut.lanes[1].baseline.slice(0, 3), original.shocks[0].cut.lanes[1].baseline);
    assert.equal(long.shocks[0].cut.lanes[1].baseline.reduce((a, b) => a + b), options.lotCents);
  }
  assert.throws(() => prepareQuotaShockPanel({ ...options, extraSessions: 9 }), /beyond available fund prices/);
  panel.cases.push({ episode: days[4], entries: [days[8]], stages: [20], status: "awaiting_mark" });
  assert.throws(() => prepareQuotaShockPanel({ ...options, extraSessions: 4 }), /cross another review/);
});

test("new stress scenarios can only weaken or tie a previously eligible policy", () => {
  const before = [{ id: "A", shockRestored: -0.25 }, { id: "B", shockRestored: 0 }];
  assert.deepEqual(quantifyAddedStress(before, [{ id: "A", shockRestored: -0.5 }, before[1]]),
    { weakerPolicies: 1, largestLossOfEdgePoints: 0.25 });
  assert.throws(() => quantifyAddedStress(before, [{ id: "A", shockRestored: 0 }, before[1]]), /cannot improve/);
});
