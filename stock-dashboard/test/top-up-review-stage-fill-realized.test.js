const test = require("node:test");
const assert = require("node:assert/strict");
const { realizedRankAnnotator, auditRealizedFill, RV_MENU } = require("../lib/top-up-review-stage-fill-realized");

test("rank 22-return variance against the preceding 504 values without current-day prices", () => {
  const t = Date.parse("2000-01-01");
  const market = Array.from({ length: 550 }, (_, i) => ({
    date: new Date(t + i * 86400000).toISOString().slice(0, 10), adjustedClose: i >= 544 ? 105 : 100
  }));
  const decision = { date: market[545].date, priorCloseDate: market[544].date };
  const early = { date: market[520].date, priorCloseDate: market[519].date };
  const annotate = realizedRankAnnotator(market);
  assert.deepEqual(annotate([decision])[0].realizedRanks, { 0: 100, 1: 0 });
  assert.deepEqual(annotate([early])[0].realizedRanks, { 0: null, 1: null });
  const altered = market.map((row) => row.date >= decision.date ? { ...row, adjustedClose: 90 } : row);
  assert.deepEqual(realizedRankAnnotator(altered)([decision]), annotate([decision]));
  assert.throws(() => annotate([{ ...decision, priorCloseDate: decision.date }]), /latest strictly prior/);
  assert.throws(() => annotate([{ ...decision, priorCloseDate: market[543].date }]), /latest strictly prior/);
});

test("VXN and realized volatility are priced on identical paired cutoff paths", () => {
  const base = "all:rise1:50:strict";
  const make = (missing) => ({ fillSignalPaths: [0, 1].map((i) =>
    Object.fromEntries(RV_MENU.map(({ id, rankSource, vxnGate }) => [id, {
      edgePercent: id.startsWith(`${base}:high:`) ? rankSource === "realized" ? [3, 1][i] : [4, 0][i] : 0,
      overdueDays: 0, unsettledCents: 0, carriedDays: 0, afterReceiptDays: 0,
      missingVxnDays: vxnGate && !rankSource && missing ? 1 : 0
    }]))) });
  const info = auditRealizedFill([make(false), make(true)], {}).earlier;
  assert.equal(info.realizedCoverage.matchedRounds, 2);
  assert.equal(info.sameCoverageAsVxn.matchedRounds, 1);
  const line = info.sameCoverageAsVxn.policies[base].byLag[1];
  assert.equal(line.realized.weakestPercent, 1);
  assert.equal(line.implied.weakestPercent, 0);
  assert.equal(line.weakestRealizedVsImplied.meanPercent, -1);
});
