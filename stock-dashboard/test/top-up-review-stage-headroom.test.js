const test = require("node:test");
const assert = require("node:assert/strict");
const { withNextCapacityFloor } = require("../lib/top-up-review-stage-headroom");
const { simulateFillSignal } = require("../lib/top-up-review-stage-fill-signal");

test("reserve a possible month-start contribution and ignore future or same-day notice times", () => {
  const first = { date: "2000-01-25", grossCents: 10000, headroom: 7000, minOrderCents: 100, deposit: true };
  const next = { date: "2000-02-01", grossCents: 6000, headroom: 3000, minOrderCents: 500, deposit: true };
  const terms = [{
    limits: [
      { published: "1999-12-31", effective: "2000-01-01", limitCents: 10000 },
      { published: "2000-01-24", effective: "2000-02-01", limitCents: 6000 },
      { published: "2000-01-25", effective: "2000-02-02", limitCents: 100 }
    ],
    minimums: [{ published: "2000-01-24", effective: "2000-02-01", minOrderCents: 500 }]
  }];
  const policy = { ordinaryCents: 3000 };
  const [prior] = withNextCapacityFloor([first, next], policy, terms);
  assert.deepEqual(prior.nextCapacityFloor, { room: 3000, minOrderCents: 500 });
  assert.deepEqual(withNextCapacityFloor([first], policy, terms)[0], prior);
  assert.deepEqual(withNextCapacityFloor([first, { ...next, grossCents: 1, headroom: 0 }], policy, terms)[0], prior);
});

test("reserve unfilled ordinary cash even away from month end", () => {
  const [row] = withNextCapacityFloor([
    { date: "2000-01-04", grossCents: 200, headroom: 0, minOrderCents: 100, deposit: true }
  ], { ordinaryCents: 350 });
  assert.equal(row.nextCapacityFloor.room, 50);
});

test("prevent a new hold from squeezing the next session when the existing backlog fills it", () => {
  const rows = [6, 6, 3, 9].map((headroom, i) => ({
    date: `2000-01-0${i + 1}`, nav: 10 - i, headroom, minOrderCents: 1,
    nextCapacityFloor: { room: [6, 3, 9, 0][i], minOrderCents: 1 }
  }));
  const policy = { scope: "all", signal: "blind", percent: 50 }, baseline = [6, 6, 0, 0];
  const plain = simulateFillSignal(rows, baseline, new Set([0]), policy, 10);
  assert.equal(plain.overdueDays, 1);
  for (const headroomGate of ["strict", "clip"]) {
    const guarded = simulateFillSignal(rows, baseline, new Set([0]), { ...policy, headroomGate }, 10);
    assert.deepEqual(guarded.amounts, [3, 6, 3, 0]);
    assert.equal(guarded.blockedHeadroomDays, 1);
    assert.equal(guarded.overdueDays, 0);
    assert.equal(guarded.unsettledCents, 0);
  }
});
