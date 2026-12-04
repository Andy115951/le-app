const test = require("node:test");
const assert = require("node:assert/strict");
const { buildSouthernPullbackForward, evaluateHorizon, verifiedDepthPrefix, candidateStatus } =
  require("../lib/qdii-southern-pullback-forward");
const { makeReceipt } = require("../lib/qdii-southern-shadow");
const { implementationDigest } = require("../scripts/study-qdii-southern-pullback-forward");
const protocol = require("../research-protocols/qdii-southern-pullback-forward-v1.json");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const start = "2030-01-01", DAY = 86400000;
const stamp = (base, i) => new Date(Date.parse(base) + i * DAY).toISOString().slice(0, 10);

test("cutoff evidence uses an immutable market capture before the open receipt and stops at the first gap", () => {
  const market = Array.from({ length: 255 }, (_, i) => ({
    date: stamp("2029-04-22", i),
    adjustedClose: i === 0 ? 999 : i > 250 ? 88 : 100
  }));
  const receipt = (i) => ({ priorCloseDate: market[i].date, date: stamp(market[i].date, 1),
    recordedAt: stamp(market[i].date, 1) + "T04:00:00.000Z" });
  const entries = [receipt(253), receipt(254)];
  const captures = [{ through: market[253].date, capturedAt: entries[0].recordedAt, hash: "first" },
    { through: market[254].date, capturedAt: entries[1].date + "T04:05:00.000Z", hash: "late" }];
  const result = verifiedDepthPrefix({ entries, market, captures });
  assert.equal(result.days.length, 1);
  assert.equal(result.days[0].captureSha256, "first");
  assert.ok(Math.abs(result.days[0].depth - 12) < 1e-8);
  assert.deepEqual(result.firstMissing, { date: entries[1].date, reason: "missing_pre_cutoff_market_capture" });
  assert.equal(verifiedDepthPrefix({ entries, market: market.slice(-10), captures }).firstMissing.reason, "needs_252_prior_closes");
});

test("all three paydays must have the same full settlement horizon and common mark before returns appear", () => {
  const days = Array.from({ length: 80 }, (_, i) => ({ date: stamp(start, i),
    nav: 100 + i, headroom: Infinity, minOrderCents: 100, depth: i >= 8 && i <= 30 ? 8 : 0 }));
  const model = { budgetCents: 6000, reservePercent: 50, purchaseFeeBps: 0 };
  const provisional = evaluateHorizon(days.slice(0, 50), { start }, model, 1);
  assert.equal(provisional.maturity, "provisional");
  assert.equal(provisional.paydays[1].thresholds["7.5"].versusEarliestPercent, null);
  const mature = evaluateHorizon(days, { start }, model, 1);
  assert.equal(mature.mark, days[54].date);
  assert.equal(mature.maturity, "ended");
  assert.ok(Object.values(mature.paydays).every((row) => row.principalCents === model.budgetCents));
  assert.equal(mature.paydays[1].thresholds["7.5"].triggeredBeforeDeadline, 1);
  assert.equal(mature.paydays[1].thresholds["10"].triggeredBeforeDeadline, 0);
  assert.equal(mature.paydays[14].thresholds["7.5"].versusEarliestPercent, 0);
  const blocked = evaluateHorizon(days.map((row) => ({ ...row, headroom: 0 })), { start }, model, 1);
  assert.equal(blocked.paydays[1].status, "unmatched_principal");
  assert.equal(blocked.paydays[1].thresholds["7.5"].versusEarliestPercent, null);
});

test("only a mature 60-month lead over all comparators in all phases can qualify for independent review", () => {
  const scored = { versusEarliestPercent: 0.6, versusFixedPercent: 0.2, versusBestNeutralPercent: 0.1,
    worstSingleCancellationPercent: 0.2, triggerQuarters: 7 };
  const phases = Object.fromEntries([1, 14, 28].map((day) => [day, { status: "mature", thresholds: { "7.5": { ...scored } } }]));
  assert.equal(candidateStatus(phases, 7.5, 60), "candidate_for_independent_validation");
  assert.equal(candidateStatus(phases, 7.5, 36), "no_adoption");
  phases[14].thresholds["7.5"].versusBestNeutralPercent = null;
  assert.equal(candidateStatus(phases, 7.5, 60), "no_adoption");
});

test("the real pinned report stops after the last timely witnessed synthetic fund receipt", () => {
  assert.equal(protocol.implementationSha256, implementationDigest());
  const receipts = [];
  const append = (entry, recordedAt) => receipts.push(makeReceipt({
    protocol: southern, receipts, entry: { ...entry, shareCode: southern.shareCode }, recordedAt
  }));
  const market = Array.from({ length: 260 }, (_, i) => ({ date: stamp("2026-12-01", i - 258), adjustedClose: 96 }));
  append({ kind: "open", date: "2026-12-01", limitCents: 26000, minOrderCents: 100, cutoffLocal: "15:00",
    priorClose: 96, priorCloseDate: "2026-11-30" }, "2026-12-01T04:00:00.000Z");
  append({ kind: "open", date: "2026-12-02", limitCents: 26000, minOrderCents: 100, cutoffLocal: "15:00",
    priorClose: 96, priorCloseDate: "2026-12-01" }, "2026-12-02T04:00:00.000Z");
  append({ kind: "nav", date: "2026-12-01", reinvestedNav: 1.2 }, "2026-12-02T06:00:00.000Z");
  append({ kind: "nav", date: "2026-12-02", reinvestedNav: 1.3 }, "2026-12-03T04:00:00.000Z");
  const captures = [{ through: "2026-11-30", capturedAt: "2026-12-01T03:00:00.000Z", hash: "a".repeat(64) },
    { through: "2026-12-01", capturedAt: "2026-12-02T05:00:00.000Z", hash: "b".repeat(64) }];
  const result = buildSouthernPullbackForward({ protocol, southern, archive: { receipts, archivedReceipts: receipts.length },
    asOf: "2026-12-03T05:00:00.000Z", market, captures,
    checkedMarket: { calendarVerifiedThrough: "2026-12-15", waitingForConfirmedCloses: [] } });
  assert.equal(result.parentVerifiedDealingDays, 2);
  assert.equal(result.cutoffVerifiedDealingDays, 1);
  assert.equal(result.status, "incomplete_cutoff_evidence");
  assert.deepEqual(result.firstMissing, { date: "2026-12-02", reason: "missing_pre_cutoff_market_capture" });
  assert.equal(result.horizons[0].paydays[1].fundedMonths, 1);
  assert.equal(result.horizons[0].paydays[14].fundedMonths, 0);
});
