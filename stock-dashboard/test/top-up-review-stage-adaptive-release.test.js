const assert = require("node:assert/strict");
const { test } = require("node:test");
const { prepareReleaseCloses, traceAdaptiveRelease } = require("../lib/top-up-review-stage-adaptive-release");

function series(prices) {
  const market = prices.map((adjustedClose, i) => ({ date: `2029-01-${String(i + 1).padStart(2, "0")}`, adjustedClose }));
  const span = market.slice(1).map(({ date }, i) => ({ date, priorCloseDate: market[i].date, headroom: 100, minOrderCents: 1 }));
  return { span, closes: prepareReleaseCloses(market), original: [span[0].date] };
}

test("a fresh dip releases half only at the opening that can already know the dip", () => {
  const { span, closes, original } = series([100, 99.5, 98.9, 97.7, 101, 102, 103]);
  const trace = (rule) => traceAdaptiveRelease({ span, receiptIndices: [0] }, original, 100, {}, closes, rule);
  assert.deepEqual(trace("dip1").amounts, [50, 0, 50, 0, 0, 0]);
  assert.deepEqual(trace("dip2").amounts, [50, 0, 0, 50, 0, 0]);
  assert.equal(trace("dip1").releasedEarly, true);
  const missed = traceAdaptiveRelease({ span: span.slice(1), receiptIndices: [0] }, original, 100, {}, closes, "dip1");
  assert.deepEqual(missed.amounts, [100, 0, 0, 0, 0]);
  assert.equal(missed.releasedEarly, false);
  const bad = [{ ...span[0], priorCloseDate: span[0].date }, ...span.slice(1)];
  assert.throws(() => traceAdaptiveRelease({ span: bad, receiptIndices: [0] }, original, 100, {}, closes, "dip1"),
    /strictly prior close/);
});

test("two-up confirmation cannot reuse closes from before first receipt", () => {
  const { span, closes } = series([97, 98, 99, 100, 101, 102, 103, 104, 105, 106]);
  const review = span.slice(2);
  const out = traceAdaptiveRelease({ span: review, receiptIndices: [0] }, [review[0].date], 100, {}, closes, "twoUp");
  assert.deepEqual(out.amounts.slice(0, 3), [50, 0, 50]);
  assert.equal(out.invested, 100);
});
