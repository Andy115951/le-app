const test = require("node:test");
const assert = require("node:assert/strict");
const { auditShallowBasis, repriceLedger } = require("../lib/top-up-shallow-basis");

const day = "2030-01-02", next = "2030-01-03", mark = "2030-01-04";
const marks = (a, b, c) => new Map([[day, a], [next, b], [mark, c]]);
const pair = { principal: 2000, fundEdgePercent: 25, fills: [
  { date: day, earliestCents: 2000, candidateCents: 1000 },
  { date: next, earliestCents: 0, candidateCents: 1000 }
] };
const data = { ndx: marks(10, 10, 22), xndx: marks(10, 10, 200), xndxCny: marks(6, 4, 12), fund: marks(60, 40, 4) };

test("repricing uses the same dated and fully deployed principal on every basis", () => {
  assert.deepEqual(repriceLedger(pair, data, mark), { ndx: 0, xndx: 0, xndxCny: 25, fund: 25 });
  assert.throws(() => repriceLedger({ ...pair, principal: 2001 }, data, mark), /fully funded/);
  assert.throws(() => repriceLedger({ ...pair, fundEdgePercent: 0 }, data, mark), /reproduce/);
});

test("a missing fill or settlement valuation cannot change the sample silently", () => {
  assert.throws(() => repriceLedger(pair, { ...data, ndx: new Map([[day, 1], [mark, 1]]) }, mark), /mark for a fill/);
  assert.throws(() => repriceLedger(pair, { ...data, ndx: new Map([[day, 1], [next, 1]]) }, mark), /terminal mark/);
});

test("market and fund marks cannot change the fingerprint of identical simulated orders", () => {
  const start = Date.parse("2019-01-01"), from = "2020-01-01";
  const market = Array.from({ length: 730 }, (_, i) => ({
    date: new Date(start + i * 86400000).toISOString().slice(0, 10), adjustedClose: 100 - i % 13
  }));
  const gross = market.map((row, i) => ({ ...row, adjustedClose: row.adjustedClose + i / 100 }));
  const rates = market.map(({ date }, i) => ({ date, cnyPerUsd: 6 + i / 5000 }));
  const rows = market.filter(({ date }) => date >= from).map(({ date, adjustedClose }) =>
    ({ date, nav: adjustedClose / 100, minOrderCents: 100, headroom: Infinity }));
  const replay = (dealingRows) => auditShallowBasis({ market, rows: dealingRows, gross, rates, from }).comparisons[0].policies[100];
  const a = replay(rows);
  const b = replay(rows.map((row, i) => ({ ...row, nav: row.nav + i / 100 })));
  assert.equal(a.executionKey, b.executionKey);
  assert.notEqual(a.meanEdgePercent.fund, b.meanEdgePercent.fund);
  assert.equal(a.meanEdgePercent.xndxCny, b.meanEdgePercent.xndxCny);
  assert.ok(Math.abs(a.meanEdgePercent.fund - a.meanEdgePercent.ndx -
    Object.values(a.attributionPoints).reduce((sum, x) => sum + x, 0)) < 1e-9);
});
