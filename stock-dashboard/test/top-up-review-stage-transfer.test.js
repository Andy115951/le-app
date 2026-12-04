const test = require("node:test");
const assert = require("node:assert/strict");
const { compareStageTransfer, screenPreBoundaryOracle } = require("../lib/top-up-review-stage-transfer");

test("the historical cut excludes unsettled marks and does not manufacture the end of an active episode", () => {
  const boundary = "2030-01-01";
  const active = "2029-11-02";
  const closed = { episode: "2029-01-02", stages: [15], mark: "2029-09-05", status: "matched" };
  const live = { ...closed, episode: active, mark: "2029-12-28" };
  const terminal = { ...live, stages: [15, 20] };
  const check = (row) => screenPreBoundaryOracle([row], active, boundary)[0].status;
  assert.equal(check(closed), "matched");
  assert.equal(check(live), "unfinished_review_at_boundary");
  assert.equal(check(terminal), "matched");
  assert.equal(check({ ...terminal, mark: boundary }), "unsettled_at_boundary");
  assert.equal(check({ ...terminal, mark: "2030-01-03" }), "unsettled_at_boundary");
  assert.equal(check({ ...terminal, status: "awaiting_mark" }), "awaiting_mark");
});

const POLICY = "fixed:0:2";
const makeRound = (weakest, overrides = {}) => ({
  episode: "2001-01-02",
  reviewIdentity: "15:2001-01-09|20:2001-01-16",
  status: "matched", entries: ["2001-01-10", "2001-01-17"], mark: "2001-02-19",
  choices: { [POLICY]: { timely: weakest + 1, weakest } },
  ...overrides
});

test("paired stage transfer separates NAV, calendar and interaction without dropping flat rounds", () => {
  const ownDates = { entries: ["2001-01-11", "2001-01-17"], mark: "2001-02-20" };
  const another = { episode: "2002-01-02", reviewIdentity: "15:2002-01-09",
    entries: ["2002-01-10"], mark: "2002-02-19" };
  const result = compareStageTransfer({
    indexCommon: [makeRound(-2), makeRound(0, another)],
    fundCommon: [makeRound(0), makeRound(0, another)],
    indexOwn: [makeRound(-1, ownDates), makeRound(0, another)],
    fundOwn: [makeRound(3, ownDates), makeRound(0, another)]
  }, POLICY);
  assert.equal(result.matchedEpisodes, 2);
  assert.equal(result.excludedReviewSets, 0);
  assert.deepEqual(result.weakest, {
    iCommon: -1, fCommon: 0, iOwn: -0.5, fOwn: 1.5,
    navEffectCommon: 1, navEffectOwn: 2, calendarEffectIndex: 0.5,
    calendarEffectFund: 1.5, interaction: 1, navSignChangesOnOwnCalendar: 1,
    calendarSignChangesWithIndexPricing: 0, winningOwnRounds: 1,
    weakestOwnAfterOmittingOne: 0
  });
  assert.equal(result.timely.fOwn, 2.5);
  assert.deepEqual(result.pairs[0].ownEntries, ownDates.entries);
});

test("unsettled or different funded review sets never count as paired", () => {
  const combined = makeRound(2, { reviewIdentity: "20:2001-01-16", entries: ["2001-01-17"] });
  const unsettled = makeRound(0, { status: "awaiting_mark" });
  for (const own of [combined, unsettled]) {
    const result = compareStageTransfer({
      indexCommon: [makeRound(1)], fundCommon: [makeRound(2)],
      indexOwn: [own], fundOwn: [own]
    }, POLICY);
    assert.equal(result.matchedEpisodes, 0);
    assert.equal(result.weakest, null);
    assert.equal(result.excludedReviewSets, own === combined ? 2 : 1);
  }
});

test("same-calendar repricing rejects a moved entry or mark", () => {
  const index = makeRound(1);
  for (const overrides of [{ entries: ["2001-01-11", "2001-01-17"] }, { mark: "2001-02-20" }]) {
    assert.throws(() => compareStageTransfer({
      indexCommon: [index], fundCommon: [makeRound(2, overrides)],
      indexOwn: [index], fundOwn: [makeRound(2)]
    }, POLICY), /Repricing must keep/);
  }
});
