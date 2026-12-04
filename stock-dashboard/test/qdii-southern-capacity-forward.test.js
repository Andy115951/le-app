const test = require("node:test");
const assert = require("node:assert/strict");
const { buildCapacityForward, evaluateHorizon } = require("../lib/qdii-southern-capacity-forward");
const { makeReceipt } = require("../lib/qdii-southern-shadow");
const { implementationDigest } = require("../scripts/study-qdii-southern-capacity-forward");
const protocol = require("../research-protocols/qdii-southern-capacity-forward-v1.json");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

function fixture() {
  const receipts = [];
  const append = (entry, recordedAt) => receipts.push(makeReceipt({ protocol: southern, receipts, recordedAt,
    entry: { ...entry, shareCode: "021000" } }));
  const market = [{ date: "2026-11-30", adjustedClose: 100 }, { date: "2026-12-01", adjustedClose: 96 },
    { date: "2026-12-02", adjustedClose: 90 }];
  for (const [date, close] of [["2026-12-02", market[1]], ["2026-12-03", market[2]]]) {
    append({ kind: "open", date, cutoffLocal: "14:30", limitCents: 50000, minOrderCents: 100,
      priorCloseDate: close.date, priorClose: close.adjustedClose }, date + "T04:00:00.000Z");
  }
  append({ kind: "nav", date: "2026-12-02", reinvestedNav: 2 }, "2026-12-03T06:00:00.000Z");
  append({ kind: "nav", date: "2026-12-03", reinvestedNav: 2 }, "2026-12-04T06:00:00.000Z");
  const asOf = "2026-12-04T07:00:00.000Z";
  return { protocol, southern, market, archive: { receipts, archivedReceipts: receipts.length }, asOf,
    checkedMarket: { calendarVerifiedThrough: "2027-12-31", waitingForConfirmedCloses: [] },
    captures: [{ through: "2026-12-01", capturedAt: "2026-12-02T03:00:00.000Z", hash: "a".repeat(64) },
      { through: "2026-12-02", capturedAt: "2026-12-03T05:00:00.000Z", hash: "b".repeat(64) }] };
}

test("A separate frozen prefix is not blocked by days before the protocol but stops at the first late market witness", () => {
  assert.equal(implementationDigest(), protocol.implementationSha256);
  const input = fixture();
  const out = buildCapacityForward(input);
  assert.equal(out.through, "2026-12-02");
  assert.equal(out.cutoffVerifiedDealingDays, 1);
  assert.equal(out.ordinaryInvestedCents, 16000);
  assert.deepEqual(out.firstMissing, { date: "2026-12-03", reason: "missing_market_capture_before_open_receipt" });
  assert.deepEqual(out.horizons[0].paydays[2], { status: "provisional", fundedMonths: 1, versusEarliestPercent: null });
  assert.equal(out.authorizesChange, false);
  assert.throws(() => buildCapacityForward({ ...input, protocol: { ...protocol, lotCents: 1 } }), /frozen/);
  const missingClose = buildCapacityForward({ ...input, checkedMarket: { ...input.checkedMarket,
    waitingForConfirmedCloses: ["2026-12-01"] } });
  assert.equal(missingClose.firstMissing.reason, "prior_official_closes_not_verified");
});

test("Do not show even a first signal payoff until all phases reach the same settlement mark", () => {
  const days = Array.from({ length: 65 }, (_, i) => {
    const date = new Date(Date.UTC(2026, 11, 2 + i)).toISOString().slice(0, 10);
    return { date, priorCloseDate: date, nav: 100 + i, headroom: 80000, minOrderCents: 100, bucket: i % 2 === 0 ? "drop" : "other" };
  });
  const short = evaluateHorizon(days.slice(0, 50), protocol, southern, 1);
  assert.equal(short.mark, null);
  assert(Object.values(short.paydays).every(({ versusEarliestPercent }) => versusEarliestPercent === null));
  const mature = evaluateHorizon(days, protocol, southern, 1);
  assert.equal(mature.mark, days[53].date);
  assert(Object.values(mature.paydays).every(({ principalCents }) => principalCents === 80000));
  assert.equal(mature.paydays[2].effectiveWaits, 1);
  assert.equal(mature.paydays[2].matchedBlindStatus, "no_distinct_matched_placement");
  assert.equal(mature.review, "no_adoption");
  const stuck = evaluateHorizon(days.map((day) => ({ ...day, headroom: 0 })), protocol, southern, 1);
  assert.equal(stuck.paydays[2].status, "unmatched_principal");
});
