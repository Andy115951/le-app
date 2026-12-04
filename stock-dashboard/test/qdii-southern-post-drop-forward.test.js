const assert = require("node:assert/strict");
const test = require("node:test");
const { buildSouthernPostDropForward, evaluateShortWait } = require("../lib/qdii-southern-post-drop-forward");
const { makeReceipt } = require("../lib/qdii-southern-shadow");
const { implementationDigest } = require("../scripts/study-qdii-southern-post-drop-forward");
const protocol = require("../research-protocols/qdii-southern-post-drop-forward-v1.json");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const fixture = () => Array.from({ length: 29 }, (_, i) => ({
  i, deposit: i === 0 || i === 26, date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10),
  nav: i === 1 ? 8 : 10, minOrderCents: 100, headroom: 8000,
  priorReturnPercent: i === 0 ? -2 : 0
}));

test("a post-drop order waits only for its second half and later months do not enter the common mark", () => {
  const days = fixture();
  const result = evaluateShortWait(days, protocol, southern, 1);
  assert.equal(implementationDigest(), protocol.implementationSha256);
  assert.equal(result.status, "mature");
  assert.equal(result.markDate, days[27].date);
  assert.deepEqual(result.triggeredFundingDates, [days[0].date]);
  assert.equal(result.outcomes.earliest.valueCents, 4000);
  assert.equal(result.outcomes.postDropWaitOne.principalCents, 4000);
  assert.equal(result.outcomes.postDropWaitOne.valueCents, 4500);
  assert.equal(result.edgeVsFixedPercent, 0);
  assert.equal(result.review, "no_adoption");
  days[0].priorReturnPercent = -1.99;
  const noSignal = evaluateShortWait(days, protocol, southern, 1);
  assert.equal(noSignal.outcomes.postDropWaitOne.valueCents, noSignal.outcomes.earliest.valueCents);
});

test("no score before the common mark or if an arm retains cash after it", () => {
  const days = fixture();
  const immature = evaluateShortWait(days.slice(0, 27), protocol, southern, 1);
  assert.equal(immature.status, "provisional");
  assert.equal(immature.edgeVsEarliestPercent, null);
  const tight = evaluateShortWait(days.map((day) => ({ ...day, headroom: day.i === 0 ? 4000 : 0 })), protocol, southern, 1);
  assert.equal(tight.status, "unmatched_principal");
  assert.equal(tight.edgeVsEarliestPercent, null);
  assert.equal(tight.outcomes.postDropWaitOne.unspentCashCents, 2000);
});

test("the five-year screen needs both baseline and blind-wait comparisons", () => {
  const days = Array.from({ length: 60 * 32 }, (_, i) => ({
    i, deposit: i % 32 === 0, date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10),
    minOrderCents: 100, headroom: 10000, nav: i % 32 === 1 ? (Math.floor(i / 32) % 2 ? 20 : 8) : 10,
    priorReturnPercent: i % 64 === 0 ? -2 : 0
  }));
  const good = evaluateShortWait(days, protocol, southern, 60);
  assert.equal(good.status, "mature");
  assert.equal(good.fundedMonths, 60);
  assert.equal(good.review, "candidate_for_independent_validation");
  const tied = evaluateShortWait(days.map((day) => ({ ...day, priorReturnPercent: -2 })), protocol, southern, 60);
  assert.equal(tied.edgeVsFixedPercent, 0);
  assert.equal(tied.review, "no_adoption");
});

test("only the parent's verified prefix counts and the trigger uses the prior two closes", () => {
  const open = makeReceipt({ protocol: southern, receipts: [], recordedAt: "2026-12-01T05:00:00.000Z",
    entry: { date: "2026-12-01", kind: "open", shareCode: "021000", cutoffLocal: "14:30",
      limitCents: 20000, minOrderCents: 100, priorCloseDate: "2026-11-30", priorClose: 98 } });
  const nav = makeReceipt({ protocol: southern, receipts: [open], recordedAt: "2026-12-02T05:00:00.000Z",
    entry: { date: "2026-12-01", kind: "nav", shareCode: "021000", reinvestedNav: 2 } });
  const input = { protocol, southern, asOf: "2026-12-02T06:00:00.000Z",
    market: [{ date: "2026-11-27", adjustedClose: 100 }, { date: "2026-11-30", adjustedClose: 98 }],
    checkedMarket: { calendarVerifiedThrough: "2027-12-31", waitingForConfirmedCloses: [] },
    archive: { receipts: [open, nav], archivedReceipts: 2 } };
  const result = buildSouthernPostDropForward(input);
  assert.equal(result.validationDealingDays, 1);
  assert.deepEqual(result.horizons[0].triggeredFundingDates, ["2026-12-01"]);
  assert.equal(result.horizons[0].outcomes.postDropWaitOne.investedCents, 2000);
  const blocked = buildSouthernPostDropForward({ ...input, archive: { receipts: [open], archivedReceipts: 1 } });
  assert.equal(blocked.validationDealingDays, 0);
  assert.deepEqual(blocked.firstMissing, { date: "2026-12-01", reason: "awaiting_published_nav" });
  assert.throws(() => buildSouthernPostDropForward({ ...input, archive: { ...input.archive,
    firstUnarchived: { date: "2026-12-02" } } }), /incomplete strict receipt archive/);
});
