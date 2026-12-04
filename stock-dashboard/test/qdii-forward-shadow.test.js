const assert = require("node:assert/strict");
const test = require("node:test");
const { makeReceipt, buildQdiiForwardShadow, evaluateShadowHorizon } = require("../lib/qdii-forward-shadow");

const protocol = { id: "qdii-nasdaq100-forward-shadow-v1", shareCode: "160213", frozenAt: "2026-11-27T11:00:00.000Z",
  start: "2026-12-01", horizons: [12, 36, 60, 120], budgetCents: 4000, purchaseFeeBps: 12,
  reservePercent: 50, dipPercent: 3, waitSessions: 22, primaryMonths: 60, minRelativeEdgePercent: 0.5 };
const open = (date = "2026-12-01", changes = {}) => ({
  kind: "open", date, shareCode: "160213", cutoffLocal: "15:00", netCapacityCents: 5000, minOrderCents: 1000,
  priorCloseDate: "2026-11-30", priorClose: 100, ...changes
});
const nav = (date = "2026-12-01") => ({ kind: "nav", date, shareCode: "160213", reinvestedNav: 1.27 });
const add = (receipts, entry, recordedAt) => makeReceipt({ protocol, receipts, entry, recordedAt });
const report = (receipts, asOf, override = {}) => buildQdiiForwardShadow({ protocol, receipts, asOf,
  market: [{ date: "2026-11-30", adjustedClose: 100 }, { date: "2026-12-01", adjustedClose: 103 }],
  marketCalendarThrough: "2027-12-31", ...override });

test("clock disallows retroactive cap and same-day NAV, and an announced future closure is allowed", () => {
  assert.throws(() => add([], open(), "2026-12-01T07:00:00.000Z"), /pre-cutoff/);
  assert.throws(() => add([], open(), "2026-12-02T05:00:00.000Z"), /pre-cutoff/);
  assert.throws(() => add([], open("2026-12-01", { cutoffLocal: "16:00" }), "2026-12-01T05:00:00.000Z"), /pre-cutoff/);
  assert.throws(() => add([], open("2026-12-01", { shareCode: "000000" }), "2026-12-01T05:00:00.000Z"), /share class/);
  assert.throws(() => add([], nav(), "2026-12-01T15:00:00.000Z"), /completed China date/);
  const future = add([], { kind: "closed", shareCode: "160213", date: "2026-12-25" }, "2026-11-27T12:00:00.000Z");
  assert.equal(report([future], "2026-11-27T12:00:00.000Z").status, "awaiting_start");
});

test("verified matched replay stops at a missing cap, unconfirmed index or unpublished NAV", () => {
  const first = add([], open(), "2026-12-01T05:00:00.000Z");
  const now = "2026-12-03T05:00:00.000Z";
  assert.equal(report([first], now).firstMissing.reason, "awaiting_published_nav");
  const quote = add([first], nav(), "2026-12-02T07:00:00.000Z");
  const ready = report([first, quote], now);
  assert.equal(ready.validationDealingDays, 1);
  assert.deepEqual(ready.firstMissing, { date: "2026-12-02", reason: "missing_pre_cutoff_evidence" });
  assert.equal(ready.horizons[0].outcomes.earliest.principalCents, 4000);
  assert.equal(ready.horizons[0].outcomes.fixedSplit22.investedCents, 2000);
  assert.equal(report([first, quote], now, { missingMarketCloses: ["2026-11-30"] }).firstMissing.reason,
    "prior_official_close_unverified");
  assert.throws(() => report([{ ...first, entry: { ...first.entry, netCapacityCents: 9999 } }, quote], now), /hash chain/);
  assert.throws(() => add([first], open(), "2026-12-01T06:00:00.000Z"), /already exists/);
  assert.throws(() => add([first, quote], nav(), now), /one earlier open receipt/);
});

test("3% signal uses the prior close; each arm shares funded cash, quota and the valuation date", () => {
  const days = Array.from({ length: 23 }, (_, index) => ({ index, deposit: index === 0 || index === 21,
    date: `day-${index}`, priorClose: index === 1 ? 96 : 100, nav: index === 0 ? 1 : index === 1 ? 0.8 : 1.2,
    netCapacityCents: index === 0 ? 3000 : 4000, minOrderCents: 1000 }));
  const complete = evaluateShadowHorizon(days, protocol, 1);
  assert.equal(complete.status, "mature");
  assert.equal(complete.markDate, "day-22");
  assert.equal(complete.review, "no_adoption");
  for (const outcome of Object.values(complete.outcomes)) {
    assert.equal(outcome.principalCents, 4000);
    assert.equal(outcome.investedCents, 4000);
  }
  assert.ok(complete.outcomes.localDip3.valueCents > complete.outcomes.earliest.valueCents);
  assert.ok(complete.outcomes.earliest.valueCents > complete.outcomes.fixedSplit22.valueCents);
  const provisional = evaluateShadowHorizon(days.slice(0, 1), protocol, 1);
  assert.equal(provisional.status, "provisional");
  assert.equal(provisional.outcomes.earliest.unspentCashCents, 1000);
  assert.equal(provisional.outcomes.fixedSplit22.unspentCashCents, 2000);
});
