const assert = require("node:assert/strict");
const test = require("node:test");
const { extractSouthernStatus, buildSouthernPreflight } = require("../lib/qdii-southern-preflight");
const { checkPriorClose, defaultPriorCloseCalendar } = require("../lib/qdii-prior-close");

const shareCode = "021000";
const today = "2026-12-01";
const sentence = "\u81ea2026\u5e7411\u670823\u65e5\u8d77\uff0c\u672c\u57fa\u91d1I\u7c7b\u4efd\u989d\u7684\u5927\u989d\u7533\u8d2d\uff08\u542b\u5b9a\u6295\u548c\u8f6c\u6362\u8f6c\u5165\uff09\u9650\u989d\u8c03\u6574\u4e3a";
const row = (amount, changes = {}) => ({ fundCode: shareCode, sgStatus: "1", transactionState: 0,
  remark: "1\u3001" + sentence + amount + "\u5143\u3002", ...changes });
const response = (rows, date = "2026\u5e7412\u67081\u65e5") => ({
  code: "ETS-5BP00000", data: { currentDate: date, fundlist: rows }
});
const options = (changes = {}) => ({ protocol: { start: today, shareCode },
  asOf: "2026-12-01T05:00:00.000Z", snapshot: response([row(135.5)]),
  market: [{ date: "2026-11-30", adjustedClose: 100 }],
  checkedMarket: { calendarVerifiedThrough: "2027-12-31", waitingForConfirmedCloses: [] },
  review: { date: today, shareCode, channel: "southern-direct-public-model", confirmedJointOpen: true,
    cutoffLocal: "15:00", minOrderCents: 200 }, ...changes });

test("one official I-class row gives the advertised gross limit, not the adjacent A-class amount", () => {
  const state = extractSouthernStatus(response([row(10, { fundCode: "016452" }), row(135.5)]));
  assert.equal(state.publicLimitCents, 13550);
  assert.equal(state.limitEffectiveOn, "2026-11-23");
  assert.throws(() => extractSouthernStatus(response([row(10), row(20)])), /exactly one/);
  assert.throws(() => extractSouthernStatus(response([row(10)], "2026\u5e7411\u670831\u65e5")), /source date/);
});

test("future amendments, competing channel clauses and suspensions never produce an inferred gross limit", () => {
  const future = row(200);
  future.remark = future.remark.replace("11\u670823", "12\u67082");
  assert.equal(extractSouthernStatus(response([future])).publicLimitCents, null);
  const ambiguous = row(200);
  ambiguous.remark += "2\u3001\u76f4\u9500\u9650\u989d50\u5143\u3002";
  assert.equal(extractSouthernStatus(response([ambiguous])).publicLimitCents, null);
  const suspended = extractSouthernStatus(response([row(200, { sgStatus: "0" })]));
  assert.equal(suspended.availability, "advertised_suspended");
  assert.equal(suspended.publicLimitCents, null);
  assert.equal(extractSouthernStatus(response([row(200, { transactionState: 10 })])).availability, "offering_only");
});

test("a scoped same-day review before cutoff produces only a draft", () => {
  const result = buildSouthernPreflight(options());
  assert.equal(result.status, "draft_only");
  assert.equal(result.writesReceipt, false);
  assert.deepEqual(result.candidateOpenEntry, { kind: "open", date: today, shareCode, cutoffLocal: "15:00",
    limitCents: 13550, minOrderCents: 200, priorCloseDate: "2026-11-30", priorClose: 100 });
  const after = buildSouthernPreflight(options({ asOf: "2026-12-01T07:00:00.000Z" }));
  assert.equal(after.status, "past_cutoff");
  assert.equal(after.candidateOpenEntry, null);
  const closed = buildSouthernPreflight(options({ confirmedClosures: [today] }));
  assert.equal(closed.status, "closed_or_no_session");
  assert.equal(closed.candidateOpenEntry, null);
});

test("an otherwise published cap cannot stand in for a verified minimum or an unavailable prior close", () => {
  const fresh = options();
  delete fresh.review.minOrderCents;
  const result = buildSouthernPreflight({ ...fresh, checkedMarket: { ...fresh.checkedMarket,
    waitingForConfirmedCloses: ["2026-11-30"] } });
  assert.equal(result.status, "needs_verified_inputs");
  assert.deepEqual(result.gaps, ["direct_minimum_not_verified", "prior_official_close_not_verified"]);
  assert.equal(result.candidateOpenEntry, null);
  const yesterday = buildSouthernPreflight(options({ snapshot: response([row(135)], "2026\u5e7411\u670830\u65e5") }));
  assert.ok(yesterday.gaps.includes("status_snapshot_not_same_day"));
  assert.equal(yesterday.candidateOpenEntry, null);
});

test("Shanghai midnight cannot reuse Friday's close while Monday is still trading", () => {
  const stale = { market: [{ date: "2026-11-27", adjustedClose: 99 }] };
  const before = buildSouthernPreflight(options({ ...stale, asOf: "2026-11-30T20:59:00.000Z" }));
  assert.deepEqual(before.priorCloseStatus, { status: "awaiting_prior_us_close", expectedDate: "2026-11-30" });
  assert.equal(before.candidateOpenEntry, null);
  const after = buildSouthernPreflight(options({ ...stale, asOf: "2026-11-30T21:00:00.000Z" }));
  assert.deepEqual(after.priorCloseStatus, { status: "prior_close_not_available", expectedDate: "2026-11-30" });
  assert.equal(after.candidateOpenEntry, null);
  assert.equal(buildSouthernPreflight(options({ asOf: "2026-11-30T21:00:00.000Z" })).status, "draft_only");
});

test("the expected prior close skips verified closures and weekends without guessing past calendar coverage", () => {
  const calendar = defaultPriorCloseCalendar;
  assert.deepEqual(checkPriorClose({ date: "2026-11-27", asOf: "2026-11-27T04:00:00.000Z",
    calendar, actualDate: "2026-11-25" }), { status: "available", expectedDate: "2026-11-25" });
  assert.deepEqual(checkPriorClose({ date: "2026-11-30", asOf: "2026-11-30T04:00:00.000Z",
    calendar, actualDate: "2026-11-27" }), { status: "available", expectedDate: "2026-11-27" });
  assert.equal(checkPriorClose({ date: "2028-01-04", asOf: "2028-01-04T04:00:00.000Z", calendar }).status, "calendar_unverified");
});
