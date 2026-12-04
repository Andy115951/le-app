const test = require("node:test");
const assert = require("node:assert/strict");
const { withBufferedNavFx } = require("../lib/top-up-nav-fx-contrast");

const market = Array.from({ length: 275 }, (_, i) => ({
  date: new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 1.01 ** i
}));
const nav = market.map(({ date }, i) => ({ date, nav: (1.01 * 1.004 * 1.002) ** i }));
const rates = market.map(({ date }, i) => ({ date, cnyPerUsd: 1.004 ** i }));
const receipt = { date: market[270].date, priorCloseDate: market[269].date };

test("RMB net NAV change subtracts CNY-per-USD growth on the exact same buffered endpoints", () => {
  const value = (mode) => withBufferedNavFx(market, nav, rates, 14, mode)(receipt).at(-1);
  assert.ok(Math.abs(value("raw") - value("fx") - value("adjusted")) < 1e-12);
  assert.ok(Math.abs(value("adjusted") - 500 * Math.log(1.002)) < 1e-10);
  assert.ok(Math.abs(value("sameAge") - 500 * Math.log(1.01)) < 1e-10);
});

test("recent unbuffered FX cannot leak, and prior FX older than four days is rejected", () => {
  const changed = rates.map((row, i) => i > 256 ? { ...row, cnyPerUsd: 20000 } : row);
  const value = (input) => withBufferedNavFx(market, nav, input, 14, "adjusted")(receipt);
  assert.deepEqual(value(changed), value(rates));
  assert.throws(() => value(rates.slice(0, 252)), /buffered matched NAV, Nasdaq and FX/);
});
