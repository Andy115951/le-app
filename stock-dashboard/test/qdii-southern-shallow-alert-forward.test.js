const test = require("node:test");
const assert = require("node:assert/strict");
const { buildShallowAlertForward } = require("../lib/qdii-southern-shallow-alert-forward");
const { makeReceipt } = require("../lib/qdii-southern-shadow");
const { implementationDigest } = require("../scripts/study-qdii-southern-shallow-alert-forward");
const protocol = require("../research-protocols/qdii-southern-shallow-alert-shadow-v1.json");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

function fixture({ oldAlert = false } = {}) {
  const market = Array.from({ length: 66 }, (_, i) => new Date(Date.UTC(2026, 10, 23 + i)))
    .filter((day) => ![0, 6].includes(day.getUTCDay())).map((day) => {
      const date = day.toISOString().slice(0, 10);
      const late = date >= "2026-12-03", trigger = oldAlert ? "2026-11-30" : "2026-12-02";
      return { date, adjustedClose: late ? 88 : date >= trigger ? 92.5 : 100 };
    });
  const receipts = [], captureHistory = [];
  const add = (entry, recordedAt) => receipts.push(makeReceipt({ protocol: southern, receipts, entry, recordedAt }));
  const days = market.flatMap(({ date }, i) => date >= protocol.start ? [{ date, prior: market[i - 1] }] : []);
  const asOf = new Date(Date.parse(market.at(-1).date) + 24 * 3600000 + 3 * 3600000).toISOString();
  for (const { date, prior } of days) {
    add({ kind: "open", date, shareCode: "021000", limitCents: 20000, minOrderCents: 100,
      cutoffLocal: "14:30", priorCloseDate: prior.date, priorClose: prior.adjustedClose }, date + "T02:00:00.000Z");
    captureHistory.push({ status: "verified_saved_inputs", capturedAt: date + "T01:00:00.000Z", through: prior.date });
  }
  for (const { date } of days) add({ kind: "nav", date, shareCode: "021000", reinvestedNav: 2 }, asOf);
  return { protocol, southern, archive: { receipts, archivedReceipts: receipts.length }, market, asOf, captureHistory,
    checked: { through: market.at(-1).date, calendarVerifiedThrough: "2027-12-31", waitingForConfirmedCloses: [] } };
}

test("Use the pinned pre-start comparison without promoting it into the main screen", () => {
  assert.equal(implementationDigest(), protocol.implementationSha256);
  const input = fixture();
  const result = buildShallowAlertForward({ ...input, asOf: protocol.frozenAt });
  assert.equal(result.status, "awaiting_start");
  assert.equal(result.scoredWindows, 0);
  assert.equal(result.authorizesChange, false);
  assert.throws(() => buildShallowAlertForward({ ...input, protocol: { ...protocol, principalCents: 80000 } }), /frozen/);
});

test("Only an after-start first shallow alert can produce a matched modeled comparison", () => {
  const old = buildShallowAlertForward(fixture({ oldAlert: true }));
  assert.equal(old.observedNewAlerts, 0);
  assert.equal(old.scoredWindows, 0);
  const current = buildShallowAlertForward(fixture());
  assert.equal(current.observedNewAlerts, 1);
  assert.equal(current.scoredWindows, 1);
  assert.equal(current.modeledComparisons.fundNav.matched, 1);
  assert.equal(current.authorizesChange, false);
});

test("Do not let a later verified capture repair an already missing pre-receipt witness", () => {
  const input = fixture();
  const original = input.captureHistory[3];
  original.capturedAt = original.capturedAt.replace("T01:", "T03:");
  const result = buildShallowAlertForward(input);
  assert.equal(result.status, "evidence_prefix_incomplete");
  assert.equal(result.firstGap.reason, "missing_original_pre_receipt_index_capture");
  assert.equal(result.verifiedDealingDays, 3);
  assert.equal(result.scoredWindows, 0);
});
