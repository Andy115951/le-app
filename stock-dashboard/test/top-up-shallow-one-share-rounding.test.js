const test = require("node:test");
const assert = require("node:assert/strict");
const { navTicks, confirmedHundredths, priceShareOrders, compareShareOrders } = require("../lib/top-up-shallow-one-share-rounding");

test("confirmed hundredths round an exact half up per order, not per day range or rounded price proxy", () => {
  assert.equal(confirmedHundredths(101, navTicks(2)), 51n);
  assert.equal(confirmedHundredths(101, navTicks(2.0001)), 50n);
  assert.equal(confirmedHundredths(202, navTicks(2)), 101n);
  assert.equal(confirmedHundredths(0, navTicks(2)), 0n);
  assert.throws(() => navTicks(2.00009), /four decimals/);
  assert.throws(() => confirmedHundredths(1.5, navTicks(2)), /whole-cent orders/);
});

test("unchanged orders cancel in the rounding bound; the same principal may round differently when split", () => {
  const plan = Array.from({ length: 3 }, () => ({ nav: 2, ticks: navTicks(2) }));
  const single = priceShareOrders(plan, [100, 202, 0], 302);
  const split = priceShareOrders(plan, [100, 101, 101], 302);
  const r = compareShareOrders(split, single);
  assert.equal(r.continuousEdgePercent, 0);
  assert.ok(r.roundedEdgePercent > 0);
  assert.equal(r.roundingDeltaShares, 0.01);
  assert.equal(r.roundingBoundShares, 0.015);
  assert.equal(compareShareOrders(single, single).roundingBoundShares, 0);
  assert.throws(() => priceShareOrders(plan, [100, 0, 0], 302), /fully deployed equal principal/);
});
