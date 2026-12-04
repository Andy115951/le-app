const assert = require("node:assert/strict");
const test = require("node:test");
const { buildSequentialVintages, matchedPlanIdentity } = require("../lib/top-up-sequential-vintages");

test("paired valuation can change the price but cannot change cash timing, signals or headroom", () => {
  const row = { date: "2030-01-02", deposit: true, headroom: 1000, minOrderCents: 100, priorCloseDate: "2029-12-31", nav: 3 };
  assert.doesNotThrow(() => matchedPlanIdentity([[row], [{ ...row, nav: 8 }]]));
  for (const altered of [{ headroom: 0 }, { minOrderCents: 1 }, { deposit: false }, { priorCloseDate: "2029-12-30" }, { date: "2030-01-03" }]) {
    assert.throws(() => matchedPlanIdentity([[row], [{ ...row, ...altered }]]), /dates, cash flows and capacity/);
  }
});

test("both training vintages precede every proxy and fund replay, with equal principal and marks", () => {
  const protocol = { shareCode: "021000", budgetCents: 4000, ordinaryCents: 16000, waitSessions: 22, reservePercent: 50, purchaseFeeBps: 0 };
  const market = [];
  for (let t = Date.parse("1989-01-01"); t <= Date.parse("2014-12-31"); t += 86400000) {
    const d = new Date(t);
    if ([1, 2, 3, 4, 5].includes(d.getUTCDay())) market.push({ date: d.toISOString().slice(0, 10), adjustedClose: 103 + market.length % 25 });
  }
  const gross = market.filter(({ date }) => date >= "1999-03-04" && !["2001-01-01", "2002-01-29"].includes(date))
    .map(({ date, adjustedClose }) => ({ date, adjustedClose: adjustedClose * 1.035 }));
  const cathay = market.filter(({ date }) => date >= "2010-09-01" && date !== "2012-05-01")
    .map(({ date, adjustedClose }) => ({ date, nav: adjustedClose / 100 }));
  const result = buildSequentialVintages({ market, gross, cathay, protocol });
  assert.deepEqual(Object.keys(result.paydays), ["1", "7", "14", "21", "28"]);
  for (const { pre2000, pre2008 } of Object.values(result.paydays)) {
    assert.ok(pre2000.trainMark < "2000-01-01");
    assert.ok(pre2008.trainMark < "2008-01-01");
    for (const vintage of [pre2000, pre2008]) for (const block of Object.values(vintage.evaluations)) {
      const [first, ...rest] = Object.values(block);
      assert.ok(first.principalCents > 0);
      for (const also of rest) assert.deepEqual([also.principalCents, also.mark, also.lots], [first.principalCents, first.mark, first.lots]);
    }
  }
  assert.throws(() => buildSequentialVintages({ market, gross: gross.filter(({ date }) => date !== "2009-03-09"), cathay, protocol }),
    /Historical sessions disagree/);
});
