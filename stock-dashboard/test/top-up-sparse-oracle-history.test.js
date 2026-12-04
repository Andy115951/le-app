const assert = require("node:assert/strict");
const test = require("node:test");
const { priceSparseOracle, auditSparseOracleHistory } = require("../lib/top-up-sparse-oracle-history");

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8);
const prices = [100, 50, 80, 100, 100, 100, 75, 60, 100, 100, 100, 90, 100, 100, 100];
const rows = prices.map((nav, index) => ({ nav, index, headroom: Infinity, minOrderCents: 100 }));
const deposits = [rows[0], rows[5], rows[10]];
const input = { rows, deposits, depths: prices.map((_, index) => index === 0 ? 0 : 20),
  markIndex: rows.length - 1, choices: [0, 1, 3], gate: 0, waitBudget: 2, thresholdPercent: 20 };

test("top-k perfect waits maximize added units without removing the rest of the deposits", () => {
  const capped = priceSparseOracle(input);
  assert.equal(capped.perfectWaits, 2);
  assert.equal(capped.minPerfectWaitsForThreshold, 2);
  const allPlans = input.choices.flatMap((a) => input.choices.flatMap((b) => input.choices.map((c) => [a, b, c])))
    .filter((lags) => lags.filter(Boolean).length <= 2)
    .map((lags) => 100 * (lags.reduce((sum, lag, i) => sum + 2000 / prices[deposits[i].index + lag] + 20, 0) / 120 - 1));
  near(capped.oracleEdgePercent, Math.max(...allPlans));
  near(capped.edgeAfterLosingBestWaitPercent, (2000 / 75 - 20) / 120 * 100);
  const one = priceSparseOracle({ ...input, waitBudget: 1 });
  assert.equal(one.minPerfectWaitsForThreshold, null);
  assert.equal(one.edgeAfterLosingBestWaitPercent, 0);
  const gated = priceSparseOracle({ ...input, gate: 15 });
  assert.equal(gated.eligibleMonths, 2);
  assert.ok(gated.oracleEdgePercent < capped.oracleEdgePercent);
});

test("oracle refuses incomplete price windows and cannot count unsettled money", () => {
  assert.throws(() => priceSparseOracle({ ...input, markIndex: 12 }), /eligible release prices/);
  const finiteCap = rows.map((row) => ({ ...row, headroom: 0 }));
  assert.throws(() => priceSparseOracle({ ...input, rows: finiteCap }), /execution trace/);
});

test("a long history scores 60 months across the three funding dates and withholds incomplete cohorts", () => {
  const market = Array.from({ length: 2900 }, (_, i) => ({
    date: new Date(Date.UTC(2021, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100 + Math.sin(i / 5)
  }));
  const all = market.filter(({ date }) => date >= "2022-01-01").map(({ date, adjustedClose }) => ({
    date, nav: adjustedClose, headroom: Infinity, minOrderCents: 100
  }));
  const run = (rows) => auditSparseOracleHistory({ rows, market, from: "2022-01-01", thresholdPercent: 0.5 });
  const priced = run(all);
  assert.equal(priced.fundingMonths, 60);
  assert.ok(priced.windows.length > 0);
  assert.equal(priced.rolling.fiveDays[0][5].windows, priced.windows.length);
  assert.deepEqual(Object.keys(priced.windows[0].paydays), ["1", "14", "28"]);
  assert.equal(run(all.slice(0, 12 * 80)).windows.length, 0);
});
