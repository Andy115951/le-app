const assert = require("node:assert/strict");
const test = require("node:test");
const { POLICIES, auditWaitScales, combineWaitScales, scaleWait } = require("../lib/top-up-depth-speed-quota-frontier");
const { stressOneShock } = require("../lib/top-up-depth-speed-quota-shock");
const { queueSplit, queueLane } = require("../lib/qdii-review-delay-queue-walk");

test("each scale returns released principal without moving the remaining delayed pieces", () => {
  const original = { earliest: 0.25, 1: 0.5, 4: 0.25 };
  assert.deepEqual(scaleWait(original, 50), { earliest: 0.625, 1: 0.25, 4: 0.125 });
  assert.deepEqual(scaleWait(original, 0), { earliest: 1 });
  assert.deepEqual(scaleWait(original, 100), original);
  assert.throws(() => scaleWait(original, 40), /declared wait scale/);
  assert.equal(POLICIES.length, 49);
});

test("a candidate must beat earliest on the same capacity scenarios, not pick a different rule in each", () => {
  const scores = (edges) => POLICIES.map((row, i) => ({ ...row, nominal: 0, nominalRestored: 0,
    shock: edges[i] ?? 0, shockRestored: edges[i] ?? 0 }));
  const joint = combineWaitScales([scores([0, 1, -1]), scores([0, -1, 1, null]).map((row, i) =>
    i === 3 ? { ...row, shock: null, shockRestored: null } : row)]);
  assert.equal(joint.conclusions.shock.best, "0/0/fixed");
  assert.equal(joint.conclusions.shock.strictlyAboveEarliest, 0);
  assert.equal(joint.conclusions.shock.qualified, 48);
});

test("only earliest failures can remove a shock from the common scoring universe", () => {
  const round = (name, room) => {
    const span = room.map((headroom, i) => ({ nav: 100 + i, headroom, minOrderCents: 1 }));
    const arrivals = [{ index: 0, stage: 20 }];
    const baseline = queueSplit(span, arrivals, 100, [{ earliest: 1 }, { earliest: 1 }]);
    return { episode: name, stages: [20], lanes: [0, 1].map(() => ({ span, arrivals, baseline, principal: 100,
      units: baseline.reduce((sum, cents, i) => sum + cents / span[i].nav, 0) })) };
  };
  const sample = [{ episode: "A", weights: [{ earliest: 1 }, { 1: 1 }], normal: round("A", [100, 100]),
    shocks: [{ start: "X", stop: "Y", cut: round("A", [0, 50]) }, { start: "U", stop: "V", cut: round("A", [100, 0]) }] }];
  const result = auditWaitScales("test", sample, 100, 0, stressOneShock);
  assert.equal(result.excludedByEarliest, 1);
  assert.equal(result.rows[0].shock, 0);
  const late = result.rows.find(({ id }) => id === "0/100/fixed");
  assert.equal(late.shock, null);
  assert.equal(late.candidateIncomplete, 1);
});

test("repricing timing cost changes net shares without changing fills or earliest shares", () => {
  const lane = {
    span: [100, 80].map((nav) => ({ nav, headroom: 1000, minOrderCents: 1 })),
    arrivals: [{ index: 0, stage: 20 }], baseline: [100, 0], units: 1, principal: 100
  };
  const weights = [{ earliest: 1 }, { 1: 1 }];
  const gross = queueLane(lane, 100, weights, "fixed", 0);
  const old = queueLane(lane, 100, weights);
  const higher = queueLane(lane, 100, weights, "fixed", 25);
  assert.deepEqual(gross, { gain: 25, units: 1, movedCents: 100, extraDays: 1 });
  assert.deepEqual(old, queueLane(lane, 100, weights, "fixed", 10));
  assert.deepEqual({ ...higher, gain: gross.gain }, gross);
  assert.ok(higher.gain < old.gain && old.gain < gross.gain);
  assert.equal(queueLane(lane, 100, [{ earliest: 1 }, { earliest: 1 }], "fixed", 100).gain, 0);
  assert.throws(() => queueLane(lane, 100, weights, "fixed", -1), /nonnegative/);
});
