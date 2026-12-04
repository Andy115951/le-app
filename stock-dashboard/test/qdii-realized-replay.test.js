const assert = require("node:assert/strict");
const test = require("node:test");
const { replayQdiiExtra } = require("../lib/qdii-realized-replay");

const open = (n, nav, fields = {}) => ({
  date: `2030-03-0${n}`, state: "open", nav,
  readyCents: 0, filledCents: 0, netCapacityCents: 3400, minOrderCents: 300, ...fields
});
const replay = (days, config = {}) => replayQdiiExtra({
  from: days[0].date, through: days.at(-1).date, days, ...config
});

test("same cash and fund: waiting trails when NAV rises, leads when it falls, and ties when flat", () => {
  for (const [terminalNav, delta] of [[4, -3400], [1, 1700], [2, 0]]) {
    const result = replay([
      open(4, 2, { readyCents: 3400 }),
      open(5, terminalNav, { filledCents: 3400 })
    ]);
    assert.equal(result.actual.terminalCents, 3400);
    assert.equal(result.actualMinusEarliestCents, delta);
    assert.equal(result.actual.investedCents, result.earliest.investedCents);
  }
});

test("both paths leave non-deployed cash in terminal value under a genuine capacity or minimum constraint", () => {
  const result = replay([
    open(4, 2, { readyCents: 900, netCapacityCents: 700, filledCents: 500 }),
    { date: "2030-03-05", state: "closed" },
    open(6, 3, { netCapacityCents: 400 })
  ]);
  assert.equal(result.fundedCents, 900);
  assert.equal(result.openDays, 2);
  assert.deepEqual(result.actual, { orderCount: 1, investedCents: 500, unspentCashCents: 400, terminalCents: 1150 });
  assert.deepEqual(result.earliest, { orderCount: 1, investedCents: 700, unspentCashCents: 200, terminalCents: 1250 });
  assert.equal(result.actualVsEarliestPercent, -8);
});

test("actual and reference cannot use money or net quota before it is eligible", () => {
  const result = replay([
    open(4, 1),
    open(5, 2, { readyCents: 1400, netCapacityCents: 0 }),
    open(6, 4, { netCapacityCents: 1000, filledCents: 1000 }),
    open(7, 3)
  ]);
  assert.equal(result.actual.terminalCents, 1150);
  assert.equal(result.earliest.terminalCents, 1150);
  assert.equal(result.earliest.orderCount, 2);
  for (const input of [
    { filledCents: 800 },
    { readyCents: 1000, netCapacityCents: 700, filledCents: 800 },
    { readyCents: 1000, filledCents: 299 }
  ]) assert.throws(() => replay([open(4, 2, input)]), /confirmed fill/);
});

test("open days require explicit ready/filled values; unknown, gaps and invalid endpoints fail closed", () => {
  for (const field of ["netCapacityCents", "filledCents", "readyCents", "minOrderCents"]) {
    assert.throws(() => replay([open(4, 2, { [field]: undefined })]), new RegExp(field));
  }
  assert.throws(() => replay([open(4, 2, { state: "unknown" }), open(5, 2)]), /verified open or closed/);
  assert.throws(() => replay([open(4, 2), open(6, 2)]), /every calendar day/);
  assert.throws(() => replay([open(4, 2), open(4, 2), open(6, 2)]), /missing or out-of-order/);
  assert.throws(() => replay([open(4, 2), { date: "2030-03-05", state: "closed" }]), /valuation date/);
  assert.throws(() => replay([open(4, 2, { state: "closed" }), open(5, 2)]), /closed days cannot/);
  assert.throws(() => replay([open(4, 0), open(5, 2)]), /positive NAV/);
  assert.throws(() => replay([open(4, 2)], { from: "2030-02-30" }), /Invalid from/);
});

test("a common purchase fee is applied to invested principal; an unfunded comparison has no percentage", () => {
  const fee = replay([open(4, 2, { readyCents: 3030, filledCents: 3030 })], { purchaseFeeBps: 100 });
  assert.equal(fee.actual.investedCents, 3030);
  assert.equal(fee.earliest.terminalCents, 3000);
  assert.equal(fee.actualMinusEarliestCents, 0);
  assert.equal(replay([open(4, 2)]).actualVsEarliestPercent, null);
  assert.throws(() => replay([open(4, 2)], { purchaseFeeBps: 501 }), /purchaseFeeBps/);
});
