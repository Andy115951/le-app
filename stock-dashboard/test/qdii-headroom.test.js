const assert = require("node:assert/strict");
const test = require("node:test");
const { buildQdiiHeadroom } = require("../lib/qdii-headroom");
const { compareOrderMinimums } = require("../lib/qdii-minimum-queue");

const open = { state: "open", limitCents: 1000, alreadyCommittedCents: 200, protectedDcaCents: 300, minOrderCents: 100 };

function fixture() {
  return { asOf: "2030-01-03T05:00:00.000Z", from: "2030-01-03", through: "2030-01-06",
    cashReadyCents: 5500, roundRemainingCents: 1100, days: [
      { ...open, date: "2030-01-03", basis: "verified", verifiedAt: "2030-01-03T04:00:00.000Z", cutoffLocal: "15:00" },
      { ...open, date: "2030-01-04", basis: "scenario", alreadyCommittedCents: 0, protectedDcaCents: 0 },
      { date: "2030-01-05", state: "closed" }, { date: "2030-01-06", state: "closed" }
    ] };
}

test("confirmed headroom protects regular contributions and never grows the round budget", () => {
  const out = buildQdiiHeadroom(fixture());
  assert.equal(out.verifiedTodayCents, 500);
  assert.equal(out.readyWithinRoundCents, 1100);
  assert.equal(out.outsideRoundCents, 4400);
  assert.equal(out.verified.plannedCents, 500);
  assert.equal(out.verified.blocked.reason, "scenario_only");
  assert.equal(out.scenario.plannedCents, 1100);
  assert.deepEqual(out.scenario.orders[1], { date: "2030-01-04", amountCents: 600, basis: "scenario" });
});

test("explicit assumption and missing account information never become verified zero capacity", () => {
  const opts = fixture();
  opts.days[0].basis = "scenario";
  assert.equal(buildQdiiHeadroom(opts).verifiedTodayCents, null);
  assert.equal(buildQdiiHeadroom(opts).todayStatus, "scenario_only");
  opts.days[0].basis = "verified";
  delete opts.days[0].protectedDcaCents;
  assert.equal(buildQdiiHeadroom(opts).todayStatus, "unknown_headroom");
  assert.equal(buildQdiiHeadroom(opts).scenario.plannedCents, 0);
  opts.days[0].verifiedAt = "2030-01-02T04:00:00.000Z";
  assert.equal(buildQdiiHeadroom(opts).todayStatus, "unverified_account_headroom");
});

test("the China cutoff is inclusive and missing days stop the modeled calendar", () => {
  const opts = fixture();
  opts.asOf = "2030-01-03T07:00:00.000Z";
  assert.equal(buildQdiiHeadroom(opts).todayStatus, "cutoff_passed");
  opts.days.splice(1, 1);
  const data = buildQdiiHeadroom(opts);
  assert.equal(data.verifiedTodayCents, 0);
  assert.equal(data.scenario.completionDate, null);
  assert.deepEqual(data.scenario.blocked, { date: "2030-01-04", reason: "unknown_day" });
});

test("a remainder below the minimum is not rounded up or marked filled", () => {
  const opts = fixture();
  opts.roundRemainingCents = 550;
  const { scenario } = buildQdiiHeadroom(opts);
  assert.equal(scenario.plannedCents, 500);
  assert.equal(scenario.remainingCents, 50);
  assert.equal(scenario.status, "not_complete_in_window");
  assert.equal(scenario.completionDate, null);
});

test("future open conditions cannot be promoted to verified and past dates are rejected", () => {
  const opts = fixture();
  opts.days[1].basis = "verified";
  assert.throws(() => buildQdiiHeadroom(opts), /future open days must be labeled scenario/);
  opts.from = "2030-01-01";
  assert.throws(() => buildQdiiHeadroom(opts), /before the declared China date/);
});

test("the optional comparison avoids a sub-minimum remainder without changing verified today", () => {
  const opts = fixture();
  opts.roundRemainingCents = 1300;
  opts.days[0] = { ...opts.days[0], limitCents: 1000, alreadyCommittedCents: 0, protectedDcaCents: 0, minOrderCents: 500 };
  opts.days[1].minOrderCents = 500;
  const unmodified = buildQdiiHeadroom(opts);
  const res = buildQdiiHeadroom({ ...opts, includeMinimumComparison: true });
  assert.deepEqual(res.verified, unmodified.verified);
  assert.equal(res.verifiedTodayCents, 1000);
  assert.equal(res.scenario.plannedCents, 1000);
  assert.equal(res.scenarioMinimumAware.plannedCents, 1300);
  assert.equal(res.scenarioMinimumAware.additionalPlannedCents, 300);
  assert.deepEqual(res.scenarioMinimumAware.orders.map(({ amountCents, basis }) => [amountCents, basis]),
    [[800, "verified"], [500, "scenario"]]);
  assert.equal(res.scenarioMinimumAware.comparisonOnly, true);
  assert.equal(res.scenarioMinimumAware.fastestForSamePrincipal.completionDate, "2030-01-04");
  assert.equal(res.scenarioRemainderGuard.comparisonOnly, true);
  assert.deepEqual(res.scenarioRemainderGuard.orders.map(({ amountCents }) => amountCents), [800, 500]);
});

test("an unknown date blocks both approaches even when a later day would close the gap", () => {
  const opts = fixture();
  opts.includeMinimumComparison = true;
  opts.days = [opts.days[0], { ...opts.days[1], date: "2030-01-05" }, opts.days[3]];
  const r = buildQdiiHeadroom(opts);
  assert.deepEqual(r.scenarioMinimumAware.blocked, { date: "2030-01-04", reason: "unknown_day" });
  assert.deepEqual(r.scenarioRemainderGuard.blocked, r.scenarioMinimumAware.blocked);
  assert.equal(r.scenarioMinimumAware.plannedCents, r.scenario.plannedCents);
  assert.equal(r.scenarioMinimumAware.completionDate, null);
  assert.equal(r.scenarioMinimumAware.fastestForSamePrincipal.lastOrderDate, "2030-01-03");
  assert.equal(r.scenarioMinimumAware.fastestForSamePrincipal.completionDate, null);
});

test("front-loading can complete later than another allocation of exactly the same principal", () => {
  const rows = [[800, 500], [1300, 1000], [500, 500]].map(([headroomCents, minOrderCents], i) => ({
    date: "2030-02-0" + (i + 1), status: "eligible", basis: "scenario", headroomCents, minOrderCents
  }));
  const plan = compareOrderMinimums(rows, 1300, { plannedCents: 1300 });
  assert.deepEqual(plan.orders.map(({ date, amountCents }) => [date, amountCents]), [["2030-02-01", 800], ["2030-02-03", 500]]);
  assert.equal(plan.completionDate, "2030-02-03");
  assert.deepEqual(plan.fastestForSamePrincipal, { status: "modeled", lastOrderDate: "2030-02-02",
    completionDate: "2030-02-02", plannedCents: 1300, orders: [{ date: "2030-02-02", amountCents: 1300, basis: "scenario" }] });
});

test("a fractional lot can complete by preserving enough for a second minimum-sized order", () => {
  const opts = fixture();
  opts.includeMinimumComparison = true;
  opts.cashReadyCents = opts.roundRemainingCents = 20050;
  opts.days = opts.days.slice(0, 2).map((d) =>
    ({ ...d, limitCents: 20000, alreadyCommittedCents: 0, protectedDcaCents: 0, minOrderCents: 100 }));
  const out = buildQdiiHeadroom(opts);
  assert.equal(out.verifiedTodayCents, 20000);
  assert.equal(out.scenario.remainingCents, 50);
  assert.equal(out.scenarioMinimumAware.completionDate, "2030-01-04");
  assert.deepEqual(out.scenarioMinimumAware.fastestForSamePrincipal.orders.map(({ amountCents }) => amountCents), [19950, 100]);
});

test("minimum-aware plans match brute-force maximum principal, front-load order and earliest finish", () => {
  const make = (caps, minimums) => caps.map((headroomCents, i) => ({
    date: "2030-02-0" + (i + 1), status: "eligible", basis: "scenario", headroomCents, minOrderCents: minimums[i]
  }));
  const preference = (candidate, incumbent) => {
    const sum = (values) => values.reduce((a, b) => a + b, 0);
    if (sum(candidate) !== sum(incumbent)) return sum(candidate) > sum(incumbent);
    const first = candidate.findIndex((n, i) => n !== incumbent[i]);
    return first !== -1 && candidate[first] > incumbent[first];
  };
  for (let budget = 0; budget <= 15; budget++) for (let cap = 2; cap < 7; cap++) {
    const rows = make([cap, 5, 6], [2, 4, 3]);
    const choices = rows.map(({ headroomCents, minOrderCents }) =>
      [0, ...Array.from({ length: headroomCents - minOrderCents + 1 }, (_, i) => i + minOrderCents)]);
    let expected = [0, 0, 0], fastest = [0, 0, 0];
    const finish = (values) => values.findLastIndex((n) => n > 0);
    const sum = (values) => values.reduce((a, b) => a + b, 0);
    for (const a of choices[0]) for (const b of choices[1]) for (const c of choices[2]) {
      if (a + b + c > budget) continue;
      const candidate = [a, b, c];
      if (preference(candidate, expected)) expected = candidate;
      if (a + b + c > sum(fastest) || (a + b + c === sum(fastest) &&
        (finish(candidate) < finish(fastest) || (finish(candidate) === finish(fastest) && preference(candidate, fastest))))) {
        fastest = candidate;
      }
    }
    const plan = compareOrderMinimums(rows, budget, { plannedCents: 0 });
    const actual = rows.map(({ date }) => plan.orders.find((order) => order.date === date)?.amountCents ?? 0);
    assert.deepEqual(actual, expected);
    const actualFastest = rows.map(({ date }) => plan.fastestForSamePrincipal.orders.find((order) => order.date === date)?.amountCents ?? 0);
    assert.deepEqual(actualFastest, fastest);
    assert.equal(plan.fastestForSamePrincipal.lastOrderDate, rows[finish(fastest)]?.date ?? null);
  }
});

test("a pathological scenario fails closed instead of rounding the reachable minima", () => {
  const rows = Array.from({ length: 13 }, (_, i) => ({ status: "eligible", minOrderCents: 2 * 3 ** i,
    headroomCents: 2 * 3 ** i, basis: "scenario" }));
  const result = compareOrderMinimums(rows, 2000000, { plannedCents: 0 });
  assert.deepEqual(result, { status: "complexity_limit", comparisonOnly: true, plannedCents: null, orders: [] });
});
