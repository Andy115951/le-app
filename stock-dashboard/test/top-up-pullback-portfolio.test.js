const test = require("node:test");
const assert = require("node:assert/strict");
const { auditPullbackPortfolio, valuePortfolioPath } = require("../lib/top-up-pullback-portfolio");
const protocol = require("../research-protocols/qdii-southern-pullback-forward-v1.json");

test("a new contribution never erases the existing unitized loss", () => {
  const marks = [{ date: "2030-01-01", nav: 10 }, { date: "2030-01-02", nav: 6 }, { date: "2030-01-03", nav: 8 }];
  const result = valuePortfolioPath(marks, [{ date: "2030-01-02", credit: 9000, fill: 9000 }], 1000);
  assert.equal(result.maxDrawdownPercent, -40);
  assert.equal(result.trough, "2030-01-02");
  assert.equal(result.value, 12800);
  assert.throws(() => valuePortfolioPath(marks, [{ date: "2030-01-02", credit: 0, fill: 40 }], 1000), /Unfunded/);
});

test("valuations on days with no fund orders still contribute to drawdown", () => {
  const marks = [{ date: "2030-01-01", nav: 10 }, { date: "2030-01-02", nav: 5 }, { date: "2030-01-03", nav: 10 }];
  const result = valuePortfolioPath(marks, [{ date: "2030-01-03", credit: 100, fill: 20 }], 1000);
  assert.equal(result.maxDrawdownPercent, -50);
  assert.equal(result.cash, 80);
  assert.throws(() => valuePortfolioPath(marks, [{ date: "2030-01-04", credit: 100, fill: 0 }], 1000), /dated NAV/);
});

test("sleeve advantage dilutes by exactly the sleeve weight at the common portfolio mark", () => {
  const from = "2030-01-01";
  const begin = Date.parse("2029-01-01");
  const market = Array.from({ length: 800 }, (_, i) => ({
    date: new Date(begin + i * 86400000).toISOString().slice(0, 10),
    adjustedClose: i % 46 < 20 ? 99 : 89
  }));
  const rows = market.filter(({ date }) => date >= from)
    .map(({ date, adjustedClose: nav }) => ({ date, nav, grossCents: Infinity, minOrderCents: 100 }));
  const model = { ordinaryCents: 16000, budgetCents: 3500, purchaseFeeBps: 0, reservePercent: 50 };
  const result = auditPullbackPortfolio({ market, rows, marks: rows, from, model, protocol });
  const oneYear = result.annualStartStudies[0];
  assert.equal(oneYear.rolling.fullyMatched, 1);
  for (const lane of Object.values(oneYear.windows[0].paydays)) for (const value of Object.values(lane)) {
    assert.ok(value.extraWeightPercent < 15);
    assert.ok(Math.abs(value.totalTerminalEdgeBps - value.extraWeightPercent * value.extraOnlyEdgePercent) < 1e-8);
  }
  assert.equal(result.annualStartStudies[1].rolling.fullyMatched, 0);
});
