const test = require("node:test");
const assert = require("node:assert/strict");
const { withLaggedNavContrast } = require("../lib/top-up-nav-gap-features");

const market = Array.from({ length: 275 }, (_, i) => ({
  date: new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 1.01 ** i
}));
const nav = market.map(({ date }, i) => ({ date, nav: 1.02 ** i }));
const row = { date: market[270].date, priorCloseDate: market[269].date };

test("NAV gap subtracts the return between the exact same older dates", () => {
  const same = withLaggedNavContrast(market, nav, 3, "sameAge")(row);
  const gap = withLaggedNavContrast(market, nav, 3, "gap")(row);
  assert.deepEqual(gap.slice(0, -1), same.slice(0, -1));
  assert.ok(Math.abs(same.at(-1) - 500 * Math.log(1.01)) < 1e-10);
  assert.ok(Math.abs(gap.at(-1) - 500 * (Math.log(1.02) - Math.log(1.01))) < 1e-10);
});

test("an unpublished NAV or a missing exact-matched endpoint cannot affect a valid gap", () => {
  const changed = nav.map((one, i) => i <= 267 ? one : { ...one, nav: 10000 });
  assert.deepEqual(withLaggedNavContrast(market, nav, 3, "gap")(row), withLaggedNavContrast(market, changed, 3, "gap")(row));
  assert.notDeepEqual(withLaggedNavContrast(market, nav, 2, "gap")(row), withLaggedNavContrast(market, changed, 2, "gap")(row));
  assert.throws(() => withLaggedNavContrast(market.filter((_, i) => i !== 267), nav, 3, "gap")(row), /matched index and NAV/);
});
