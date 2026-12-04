const test = require("node:test");
const assert = require("node:assert/strict");
const { auditDay28Transfer, scoreBlock } = require("../lib/top-up-day28-transfer");

const market = Array.from({ length: 5100 }, (_, i) => ({
  date: new Date(Date.UTC(2013, 0, i + 1)).toISOString().slice(0, 10),
  adjustedClose: 100 + i
})).filter(({ date }) => date <= "2026-09-10");
const makeRows = (nav) => market.map(({ date }, i) => ({ date, nav: nav(i), headroom: Infinity, minOrderCents: 100 }));

test("day 28 stays fixed, settlements cannot cross conversion, and changing NAV cannot move the lots", () => {
  const flat = makeRows(() => 1);
  const falling = makeRows((i) => 20 - i / 1000);
  const rising = makeRows((i) => 1 + i / 1000);
  const options = { market, cathay: flat, guangfa: falling, dacheng: rising, includeArrivalSpread: true };
  const [old, feeder] = auditDay28Transfer(options).regimes;
  assert.ok(old.full.mark <= "2023-08-31");
  assert.ok(old.full.fundingMonths.at(-1) < "2023-08");
  assert.equal(feeder.full.fundingMonths[0], "2023-09");
  assert.ok(old.full.funds.guangfa.grossPercent > 0 && old.full.funds.dacheng.grossPercent < 0);
  assert.ok(Math.abs(old.full.funds.cathay.grossPercent) < 1e-10);
  for (const regime of [old, feeder]) {
    assert.deepEqual(regime.arrivalSpread.fundingMonths, regime.full.fundingMonths);
    assert.equal(regime.arrivalSpread.funds.cathay[0].steady[-2], 0);
    assert.ok(regime.arrivalSpread.mark <= regime.through);
    assert.ok(regime.disjointTwelveMonthWindows.every(({ from, mark, fundingMonths }, i, windows) =>
      mark <= regime.through && fundingMonths.length === 12 && (!i || from > windows[i - 1].mark)));
  }
  assert.throws(() => auditDay28Transfer({ ...options, dacheng: rising.filter(({ date }) => date !== "2023-08-31") }),
    /checked three-fund endpoint/);
});

test("a quoted hypothetical break-even charge applies only to added order dates", () => {
  const rows = makeRows((i) => 20 - i / 1000);
  const score = scoreBlock(market, rows, "2016-01-01", "2017-02-28", "2016-12-31");
  assert.equal(score.months.length, 12);
  assert.equal(score.extraOrderDates, 12);
  assert.ok(score.grossPercent > 0);
  assert.ok(Math.abs(score.netAt10CentsPerExtraOrder -
    score.grossPercent * (1 - 10 / score.breakEvenPerExtraOrderCents)) < 1e-10);
  assert.ok(score.netAt10Bps < score.grossPercent);
});
