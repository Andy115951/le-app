const test = require("node:test");
const assert = require("node:assert/strict");
const { buildSouthernShallowOneForward, scoreShallowOneHorizon, shallowReviewStatus } =
  require("../lib/qdii-southern-shallow-one-forward");
const { makeReceipt } = require("../lib/qdii-southern-shadow");
const { implementationDigest } = require("../scripts/study-qdii-southern-shallow-one-forward");
const protocol = require("../research-protocols/qdii-southern-shallow-one-shadow-v1.json");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const day = (start, offset) => new Date(Date.parse(start) + offset * 86_400_000).toISOString().slice(0, 10);

test("1% uses a shared mark, scores matched principal only, and does not rate an immature period", () => {
  const start = "2030-01-01";
  const model = { budgetCents: 4000, reservePercent: 50, purchaseFeeBps: 0 };
  const rows = Array.from({ length: 80 }, (_, i) => ({ date: day(start, i), nav: i === 2 ? 80 : 100, depth: i === 2 ? 1 : 0,
    headroom: Infinity, minOrderCents: 100 }));
  const incomplete = scoreShallowOneHorizon(rows.slice(0, 54), start, model, 1);
  assert.equal(incomplete.commonMark, null);
  assert.deepEqual(incomplete.paydays[1], { status: "provisional", fundedMonths: 1 });
  const complete = scoreShallowOneHorizon(rows, start, model, 1);
  assert.equal(complete.commonMark, rows[54].date);
  assert.ok(Object.values(complete.paydays).every((row) => row.principalCents === model.budgetCents && row.status === "mature"));
  assert.equal(complete.paydays[1].versusEarliestPercent, 12.5);
  assert.equal(complete.paydays[1].edgeWithoutBestWaitPercent, 0);
  assert.equal(complete.paydays[1].rotations, 0);
  const blocked = scoreShallowOneHorizon(rows.map((row) => ({ ...row, headroom: 0 })), start, model, 1);
  assert.equal(blocked.paydays[1].status, "unmatched_principal");
  assert.equal(blocked.paydays[1].versusEarliestPercent, null);
});

test("only the complete 60-month comparison can pass, with all three phases beating the strongest controls", () => {
  const row = { status: "mature", versusEarliestPercent: 0.5, versusBestFixedWaitPercent: 0.1,
    versusBestRotationPercent: 0.1, edgeWithoutBestWaitPercent: 0.1, earlyDelayedTriggerQuarters: 5 };
  const paydays = { 1: { ...row }, 14: { ...row }, 28: { ...row } };
  assert.equal(shallowReviewStatus(60, paydays), "candidate_for_independent_review");
  assert.equal(shallowReviewStatus(36, paydays), "no_adoption");
  for (const key of ["versusBestFixedWaitPercent", "versusBestRotationPercent", "edgeWithoutBestWaitPercent", "earlyDelayedTriggerQuarters"]) {
    assert.equal(shallowReviewStatus(60, { ...paydays, 14: { ...row, [key]: 0 } }), "no_adoption");
  }
});

test("only the frozen shadow with a cutoff witness can use an opening and final NAV", () => {
  assert.equal(protocol.implementationSha256, implementationDigest());
  const from = southern.start;
  const receipts = [];
  const append = (entry, recordedAt) => receipts.push(makeReceipt({
    protocol: southern, receipts, entry: { ...entry, shareCode: southern.shareCode }, recordedAt
  }));
  const market = Array.from({ length: 261 }, (_, i) => ({ date: day(from, i - 259), adjustedClose: 96 }));
  for (const i of [0, 1]) append({ kind: "open", date: day(from, i), limitCents: 26000, minOrderCents: 100,
    cutoffLocal: "15:00", priorClose: 96, priorCloseDate: day(from, i - 1) }, day(from, i) + "T04:00:00.000Z");
  for (const i of [0, 1]) append({ kind: "nav", date: day(from, i), reinvestedNav: 1.2 + i / 10 }, day(from, i + 2) + "T04:00:00.000Z");
  const captures = [{ through: day(from, -1), capturedAt: from + "T03:00:00.000Z", hash: "a".repeat(64) },
    { through: from, capturedAt: day(from, 1) + "T05:00:00.000Z", hash: "b".repeat(64) }];
  const args = { protocol, southern, archive: { receipts, archivedReceipts: receipts.length }, market, captures,
    asOf: day(from, 4) + "T05:00:00.000Z",
    checkedMarket: { calendarVerifiedThrough: day(from, 15), waitingForConfirmedCloses: [] } };
  const scored = buildSouthernShallowOneForward(args);
  assert.equal(scored.verifiedDealingDays, 1);
  assert.equal(scored.status, "incomplete_cutoff_evidence");
  assert.deepEqual(scored.firstMissing, { date: day(from, 1), reason: "missing_pre_cutoff_market_capture" });
  assert.throws(() => buildSouthernShallowOneForward({ ...args, protocol: { ...protocol, drawdownPercent: 0.9 } }), /frozen shallow-one/);
  assert.throws(() => buildSouthernShallowOneForward({ ...args, protocol: { ...protocol,
    frozenAt: from + "T00:00:00.000Z" } }), /frozen shallow-one/);
});
