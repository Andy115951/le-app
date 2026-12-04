const assert = require("node:assert/strict");
const test = require("node:test");
const { buildQdiiMultiHeadroom, maximumAllocation } = require("../lib/qdii-multi-headroom");

const asOf = "2030-03-04T06:30:00.000Z", verifiedAt = "2030-03-04T06:20:00.000Z";
const pool = (id, remainingCents, time = verifiedAt) => ({ id, remainingCents, verifiedAt: time });
const route = (id, poolId, headroomCents, minOrderCents, extra = {}) => ({
  id, poolId, headroomCents, minOrderCents, state: "open", cutoffLocal: "15:00", verifiedAt, ...extra
});
const input = (pools, routes, values = {}) => ({ asOf, cashReadyCents: 1700, roundRemainingCents: 1600, pools, routes, ...values });

test("two entrances of the same verified pool cannot multiply its daily capacity", () => {
  const result = buildQdiiMultiHeadroom(input([pool("share-a", 1100)],
    [route("web", "share-a", 800, 100), route("app", "share-a", 800, 100)]));
  assert.equal(result.usableCents, 1600);
  assert.equal(result.maxWithinCheckedRoutesCents, 1100);
  assert.equal(result.scope, "listed_routes_only");
  assert.equal(result.illustrativeAllocation.reduce((sum, o) => sum + o.amountCents, 0), 1100);
});

test("per-order minimum can require a smaller entrance instead of greedily filling the largest cap", () => {
  const result = buildQdiiMultiHeadroom(input([pool("a", 60), pool("b", 55), pool("c", 50)],
    [route("large", "a", 60, 60), route("mid", "b", 55, 55), route("small", "c", 50, 45)],
    { cashReadyCents: 100, roundRemainingCents: 100 }));
  assert.equal(result.maxWithinCheckedRoutesCents, 100);
  assert.deepEqual(result.illustrativeAllocation.map(({ routeId, amountCents }) => [routeId, amountCents]), [["mid", 55], ["small", 45]]);
});

test("unknown shared scope or stale status is not spendable, and cutoff is inclusive", () => {
  const result = buildQdiiMultiHeadroom(input([pool("share-a", 1000), pool("stale", 1000, "2030-03-03T06:20:00.000Z")], [
    route("safe", "share-a", 650, 100), route("different", null, 1200, 100),
    route("old", "stale", 1200, 100), route("expired", "share-a", 1200, 100, { cutoffLocal: "14:30" }),
    route("tomorrow", "share-a", 1200, 100, { verifiedAt: "2030-03-05T06:20:00.000Z" })
  ]));
  assert.equal(result.scope, "partial");
  assert.equal(result.maxWithinCheckedRoutesCents, 650);
  assert.deepEqual(result.statuses.map(({ status }) => status),
    ["eligible", "unverified_shared_pool", "unverified_shared_pool", "cutoff_passed", "unverified_status"]);
});

test("an all-unknown answer is null, distinguishable from checked closure or no ready cash", () => {
  const unknown = input([], [route("a", null, 550, 100)]);
  assert.equal(buildQdiiMultiHeadroom(unknown).maxWithinCheckedRoutesCents, null);
  assert.equal(buildQdiiMultiHeadroom({ ...unknown, roundRemainingCents: 0 }).maxWithinCheckedRoutesCents, 0);
  const closed = input([], [route("a", null, null, null, { state: "closed" })]);
  assert.equal(buildQdiiMultiHeadroom(closed).maxWithinCheckedRoutesCents, 0);
  assert.throws(() => buildQdiiMultiHeadroom({ ...unknown, routes: [unknown.routes[0], unknown.routes[0]] }), /duplicate/);
});

test("interval method agrees with exhaustive per-cent orders on small shared-cap grids", () => {
  const routes = [{ id: "a", poolId: "one", minOrderCents: 2, headroomCents: 5 },
    { id: "b", poolId: "one", minOrderCents: 3, headroomCents: 6 },
    { id: "c", poolId: "two", minOrderCents: 1, headroomCents: 3 }];
  for (let cap1 = 0; cap1 < 10; cap1++) for (let cap2 = 0; cap2 < 5; cap2++) for (let budget = 0; budget <= 12; budget++) {
    let brute = 0;
    for (const a of [0, 2, 3, 4, 5]) for (const b of [0, 3, 4, 5, 6]) for (const c of [0, 1, 2, 3]) {
      if (a + b <= cap1 && c <= cap2 && a + b + c <= budget) brute = Math.max(brute, a + b + c);
    }
    const { totalCents, illustrativeAllocation } = maximumAllocation(routes, new Map([["one", cap1], ["two", cap2]]), budget);
    assert.equal(totalCents, brute);
    assert.equal(illustrativeAllocation.reduce((sum, r) => sum + r.amountCents, 0), brute);
  }
});
