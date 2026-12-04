const test = require("node:test");
const assert = require("node:assert/strict");
const { compareRecurringCarry, studyRecurringCarry } = require("../lib/qdii-remainder-carry");

const day = (date, headroom, minOrderCents = 500) => ({ date, headroom, minOrderCents });

test("A later funded receipt can absorb the greedy tail without changing final principal", () => {
  const rows = [day("2030-01-02", 1000), day("2030-01-03", 1000), day("2030-02-01", 2000)];
  const outcome = compareRecurringCarry(rows, [0, 2], 1300);
  assert.equal(outcome.greedy.investedCents, 2600);
  assert.equal(outcome.guard.investedCents, 2600);
  assert.equal(outcome.greedy.cashDaysCents, 600);
  assert.equal(outcome.guard.cashDaysCents, 500);
  assert.equal(outcome.guard.orderCount - outcome.greedy.orderCount, 1);
  assert.equal(outcome.greedy.meanCompletedDelayOpenDays, 1);
  assert.equal(outcome.guard.meanCompletedDelayOpenDays, 0.5);
});

test("A missed later extra-access day can make the guard deploy less than greedy", () => {
  const rows = [day("2030-01-02", 1000), day("2030-01-03", 1000)];
  const out = studyRecurringCarry({ rows, lots: [1300], paydays: [1, 28] }).cases;
  assert.equal(out[0].nominal.greedy.investedCents, 1000);
  assert.equal(out[0].nominal.guard.investedCents, 1300);
  assert.deepEqual(out[0].oneExtraAccessMiss.investedCentsDelta, { min: -200, max: -200 });
  assert.equal(out[0].oneExtraAccessMiss.casesGuardDeploysLess, 2);
  assert.equal(out[1].fundedMonths, 0);
  assert.equal(out[1].nominal.guard.investedCents, 0);
});

test("A whole closed month does not erase its funded receipt", () => {
  const rows = [day("2030-01-02", 6000), day("2030-03-01", 6000)];
  const [out] = studyRecurringCarry({ rows, lots: [1300], paydays: [1] }).cases;
  assert.equal(out.fundedMonths, 3);
  assert.equal(out.nominal.greedy.investedCents, 3900);
});

test("Cash still arrives on its scheduled funding session if quota there is missed", () => {
  const rows = [day("2030-01-02", 2000), day("2030-01-03", 2000)];
  const { greedy, guard } = compareRecurringCarry(rows, [0], 1300, 0);
  assert.deepEqual(greedy, guard);
  assert.equal(greedy.filledLots, 1);
  assert.equal(greedy.cashDaysCents, 1300);
  assert.equal(greedy.meanCompletedDelayOpenDays, 1);
});
