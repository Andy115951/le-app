const test = require("node:test");
const assert = require("node:assert/strict");
const { downsideShare, withDownsideShare } = require("../lib/top-up-downside-share");

const closes = (values) => values.map((adjustedClose) => ({ adjustedClose }));

test("downside share weights losses by squared magnitude, not their frequency", () => {
  const original = Array(19).fill(100).concat(100 * Math.exp(-0.1), 100 * Math.exp(0.1));
  assert.ok(Math.abs(downsideShare(closes(original), 20) - 0.2) < 1e-9);
  assert.equal(downsideShare(closes(Array(21).fill(100)), 20), 0.5);
  assert.equal(downsideShare(closes(Array.from({ length: 21 }, (_, i) => 100 - i)), 20), 1);
  assert.throws(() => downsideShare(closes(original), 19), /20 known/);
});

test("including the order date's US close cannot change the before-cutoff feature", () => {
  const market = Array.from({ length: 310 }, (_, i) => ({
    date: new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100 + i
  }));
  const order = { date: market[300].date, priorCloseDate: market[299].date };
  const corrected = market.map((row, i) => i === 300 ? { ...row, adjustedClose: 5 } : row);
  const feature = withDownsideShare(market)(order);
  assert.equal(feature.length, 5);
  assert.equal(feature[4], 0);
  assert.deepEqual(withDownsideShare(corrected)(order), feature);
  assert.ok(withDownsideShare(corrected)({ date: market[301].date, priorCloseDate: market[300].date })[4] > 0.99);
});
