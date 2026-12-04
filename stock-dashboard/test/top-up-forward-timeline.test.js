const assert = require("node:assert/strict");
const test = require("node:test");
const { buildForwardTimeline, buildIndexSettlementTimeline } = require("../lib/top-up-forward-timeline");
const feed = require("../research-protocols/top-up-forward-v1.json");
const dip = require("../research-protocols/top-up-local-forward-v2.json");
const extension = require("../research-protocols/nasdaq-calendar-extension-2027.json");

const spec = { id: "synthetic-forward", start: "2027-04-01", months: 2, lastPayday: 1, tailSessions: 5 };
const input = (overrides = {}) => ({ scope: "verified_forward_evidence_only_no_orders", state: "keep_benchmark",
  thresholdPercent: 0.5, baseline: "earliest_eligible_extra_execution", cohorts: [{ key: "example", protocolId: spec.id,
    sampleStart: spec.start, primaryMonths: spec.months, fundedMonths: 1, primaryMark: "2027-04-30",
    candidates: [{ state: "awaiting_mature_window" }], ...overrides }] });
const build = (gate = input(), example = spec) => buildForwardTimeline(gate, { example });

test("the nominal month is not a dealing date or a verified settlement", () => {
  const report = build();
  assert.equal(report.authorizesChange, false);
  assert.equal(report.scoredCohorts, 0);
  assert.equal(report.earliestMarkNotBefore, "2027-05-10");
  assert.deepEqual(report.cohorts[0], { cohort: "example", start: spec.start, fundingMonths: 2, verifiedFundedMonths: 1,
    finalNominalFundingDay: "2027-05-01", tailSessions: 5, markNotBefore: "2027-05-10", verifiedScoredMark: null,
    disjointStartNotBefore: "2027-05-11" });
});

test("last required payday and a later verified score constrain different boundaries", () => {
  const report = build(input({ primaryMark: "2027-06-15", fundedMonths: 2, candidates: [{ state: "did_not_clear_screen" }] }),
    { ...spec, lastPayday: 28 });
  assert.equal(report.earliestMarkNotBefore, "2027-06-04");
  assert.equal(report.scoredCohorts, 1);
  assert.equal(report.cohorts[0].verifiedScoredMark, "2027-06-15");
  assert.equal(report.cohorts[0].disjointStartNotBefore, "2027-06-16");
  assert.equal(report.authorizesChange, false);
});

test("full funding without a scored state cannot create a verified mark", () => {
  const report = build(input({ fundedMonths: 2, primaryMark: "2027-05-14", candidates: [{ state: "unmatched_principal" }] }));
  assert.equal(report.scoredCohorts, 0);
  assert.equal(report.cohorts[0].verifiedScoredMark, null);
});

test("an alleged scored mark needs complete funding and a valid date no earlier than the floor", () => {
  const candidates = [{ state: "candidate_for_independent_validation" }];
  for (const overrides of [{ fundedMonths: 1, primaryMark: "2027-05-14" }, { fundedMonths: 2, primaryMark: "2027-05-07" },
    { fundedMonths: 2, primaryMark: "2027-06-31" }]) {
    assert.throws(() => build(input({ ...overrides, candidates })), /cannot precede/);
  }
});

test("timeline inputs cannot silently describe a different or incomplete protocol set", () => {
  assert.throws(() => build(input({ protocolId: "different" })), /match the registered cohort/);
  assert.throws(() => build(input({ primaryMonths: 3 })), /match the registered cohort/);
  assert.throws(() => build({ ...input(), cohorts: [] }), /complete forward evidence gate/);
});

const index = { market: [{ date: "2026-11-30" }], start: feed.start,
  calendarVerifiedThrough: extension.verifiedThrough, closedDates: [...feed.calendar.closedDates, ...extension.closedDates],
  reviewWait: feed.settings.waitSessions, dipWait: dip.rule.waitSessions, primaryMonths: feed.gate.primaryMonths };

test("planning skips verified holidays without certifying the funding or settlement close", () => {
  const t = buildIndexSettlementTimeline(index);
  assert.equal(t.scope, "index_calendar_planning_not_a_score");
  assert.deepEqual(t.dip.firstSettlement, { fundingDate: "2026-12-01", fundingVerified: false,
    settlementDate: "2027-01-04", state: "awaiting_verified_close" });
  assert.deepEqual(t.review.firstSettlement, { fundingDate: "2026-12-01", fundingVerified: false,
    settlementDate: "2027-03-04", state: "awaiting_verified_close" });
  assert.deepEqual(t.common, t.review);
  assert.deepEqual(t.primary, { months: 60, finalNominalFundingDay: "2031-11-01",
    dipWeekdayFloor: "2031-12-03", reviewWeekdayFloor: "2032-01-29" });
  const short = buildIndexSettlementTimeline({ ...index, calendarVerifiedThrough: "2026-12-31" });
  assert.equal(short.dip.firstSettlement.state, "calendar_extension_required");
  assert.equal(short.dip.firstSettlement.settlementDate, null);
});

test("a verified close, not the arrival of its calendar day, advances the pending settlement", () => {
  const market = [...index.market];
  for (let t = Date.parse(index.start); t <= Date.parse("2027-03-04"); t += 86400000) {
    const day = new Date(t);
    const date = day.toISOString().slice(0, 10);
    if (day.getUTCDay() % 6 && !index.closedDates.includes(date)) market.push({ date });
  }
  const before = buildIndexSettlementTimeline({ ...index, market: market.slice(0, -1) });
  assert.equal(before.review.nextUnsettled.state, "awaiting_verified_close");
  assert.equal(before.review.nextUnsettled.fundingVerified, true);
  const after = buildIndexSettlementTimeline({ ...index, market });
  assert.equal(after.review.firstSettlement.state, "verified");
  assert.equal(after.review.nextUnsettled.fundingDate, "2027-01-04");
  assert.equal(after.common.nextUnsettled.state, "awaiting_verified_close");
});
