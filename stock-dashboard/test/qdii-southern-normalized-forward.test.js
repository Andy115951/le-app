const assert = require("node:assert/strict");
const test = require("node:test");
const { buildSouthernNormalizedForward, evaluateNormalizedHorizon, scheduleMonthlyExtra } = require("../lib/qdii-southern-normalized-forward");
const { makeReceipt } = require("../lib/qdii-southern-shadow");
const protocol = require("../research-protocols/qdii-southern-normalized-forward-v1.json");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

test("funds once on or after the 14th, never backdates, and refuses coincident monthly lots", () => {
  const dates = ["2026-12-11", "2026-12-15", "2026-12-16", "2027-01-12", "2027-01-14"];
  const rows = scheduleMonthlyExtra(dates.map((date) => ({ date })), protocol.start, protocol.fundingDayShanghai);
  assert.deepEqual(rows.filter(({ deposit }) => deposit), [
    { date: "2026-12-15", scheduled: "2026-12-14", deposit: true },
    { date: "2027-01-14", scheduled: "2027-01-14", deposit: true }
  ]);
  assert.throws(() => scheduleMonthlyExtra([{ date: "2027-01-14" }], protocol.start, 14), /Multiple scheduled deposits/);
});

test("mature scoring uses only the target principal and fails closed if any arm has cash left", () => {
  const days = Array.from({ length: 23 }, (_, i) => ({
    date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10),
    i, deposit: i === 0 || i === 21, scheduled: i === 0 ? "2029-12-14" : "2030-01-14",
    headroom: 10000, minOrderCents: 100, nav: i === 1 ? 8 : 10,
    normalizedDrop: i === 0, previousReturnPercent: i === 0 ? -3 : 0
  }));
  assert.equal(evaluateNormalizedHorizon(days.slice(0, 22), protocol, southern, 1).edgeVsEarliestPercent, null);
  const result = evaluateNormalizedHorizon(days, protocol, southern, 1);
  assert.equal(result.status, "mature");
  assert.equal(result.markDate, days.at(-1).date);
  assert.equal(result.outcomes.earliest.principalCents, 4000);
  assert.equal(result.outcomes.normalizedDrop.valueCents, 4500);
  assert.equal(result.edgeVsFrequencyMatchedPercent, 12.5);
  assert.deepEqual(result.normalizedTriggerOmissions, [{ date: days[0].date, edgeVsEarliestPercent: 0 }]);
  const blocked = evaluateNormalizedHorizon(days.map((row) => ({ ...row, headroom: row.i === 0 ? 4000 : 0 })), protocol, southern, 1);
  assert.equal(blocked.status, "unmatched_principal");
  assert.equal(blocked.edgeVsFixedPercent, null);
});

test("primary screening requires five signal quarters and no dominant trigger", () => {
  const sample = (triggerMonths, priceForTrigger) => Array.from({ length: 60 * 32 }, (_, i) => {
    const month = Math.floor(i / 32), trigger = triggerMonths.includes(month);
    return { date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10), i,
      deposit: i % 32 === 0, scheduled: new Date(Date.UTC(2030, month, 14)).toISOString().slice(0, 10),
      normalizedDrop: trigger, previousReturnPercent: trigger ? -3 : 0,
      headroom: 10000, minOrderCents: 100, nav: i % 32 === 1 ? (trigger ? priceForTrigger(month) : 20) : 10 };
  });
  const qualify = [0, 3, 6, 9, 12];
  const valid = evaluateNormalizedHorizon(sample(qualify, () => 8), protocol, southern, 60);
  assert.equal(valid.triggerQuarters, 5);
  assert.equal(valid.review, "candidate_for_independent_validation");
  const sparse = evaluateNormalizedHorizon(sample(qualify.slice(1), () => 8), protocol, southern, 60);
  assert.ok(sparse.edgeVsEarliestPercent > 0.5);
  assert.equal(sparse.review, "no_adoption");
  const dominated = evaluateNormalizedHorizon(sample(qualify, (i) => i === 0 ? 5 : 10), protocol, southern, 60);
  assert.ok(dominated.edgeVsEarliestPercent > 0.5);
  assert.equal(dominated.normalizedTriggerOmissions[0].edgeVsEarliestPercent, 0);
  assert.equal(dominated.review, "no_adoption");
});

test("the archived Southern prefix can be open before any scheduled extra is funded", () => {
  const market = Array.from({ length: 28 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 10, i + 3)).toISOString().slice(0, 10), adjustedClose: 100 + (i % 2)
  }));
  const open = makeReceipt({ protocol: southern, receipts: [], recordedAt: "2026-12-01T05:00:00.000Z",
    entry: { date: "2026-12-01", kind: "open", shareCode: "021000", cutoffLocal: "14:30", limitCents: 20000,
      minOrderCents: 100, priorCloseDate: market.at(-1).date, priorClose: market.at(-1).adjustedClose } });
  const nav = makeReceipt({ protocol: southern, receipts: [open], recordedAt: "2026-12-02T05:00:00.000Z",
    entry: { date: "2026-12-01", kind: "nav", shareCode: "021000", reinvestedNav: 2 } });
  const input = { protocol, southern, market, asOf: "2026-12-02T06:00:00.000Z",
    checkedMarket: { calendarVerifiedThrough: "2027-12-31", waitingForConfirmedCloses: [] } };
  const result = buildSouthernNormalizedForward({ ...input, archive: { receipts: [open, nav], archivedReceipts: 2 } });
  assert.equal(result.validationDealingDays, 1);
  assert.equal(result.horizons[0].status, "awaiting_scheduled_funding");
  assert.throws(() => buildSouthernNormalizedForward({ ...input, archive: { receipts: [open, nav], archivedReceipts: 1 } }),
    /incomplete receipt archive/);
});
