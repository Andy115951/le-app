const test = require("node:test");
const assert = require("node:assert/strict");
const { auditDachengTransfer } = require("../lib/top-up-dacheng-transfer");
const protocol = require("../research-protocols/qdii-southern-shallow-one-shadow-v1.json");
const model = { budgetCents: 4000, reservePercent: 50, purchaseFeeBps: 0 };

test("a product conversion cannot borrow pre-conversion funding years or settlement marks", () => {
  const market = Array.from({ length: 5100 }, (_, i) => ({
    date: new Date(Date.UTC(2013, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100
  })).filter(({ date }) => date <= "2026-11-25");
  const rows = market.filter(({ date }) => date >= "2015-01-01").map(({ date }) =>
    ({ date, nav: 1, headroom: Infinity, minOrderCents: 100 }));
  const options = { market, cathay: rows, dacheng: rows, model, protocol };
  const [before, after] = auditDachengTransfer(options).regimes;
  assert.ok(before.dachengCommon[1].rolling.windows > 0);
  assert.equal(before.dachengCommon[1].rolling.passCounts.positive, 0);
  assert.equal(after.dachengCommon[1].rolling.windows, 0);
  assert.deepEqual(after.dachengCommon, after.cathayCommon);
  assert.throws(() => auditDachengTransfer({ ...options, dacheng: rows.filter(({ date }) => date !== "2023-08-31") }),
    /checked common NAV endpoint/);
});
