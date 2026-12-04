const test = require("node:test");
const assert = require("node:assert/strict");
const { summarizeCadence, fundingOpportunity } = require("../lib/top-up-review-opportunity");

const day = (i) => new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10);
const obs = (date, hits, episode = date) => ({ date, hits, episode });

test("A same-day double crossing counts as one review date, and partial years are not quiet full years", () => {
  const market = [obs("2026-02-07", [10]), obs("2027-06-12", [10, 15, 20]), obs("2030-03-01", [15])];
  const result = summarizeCadence(market, "2026-01-01", "2030-11-27");
  assert.equal(result.reviewDates, 2);
  assert.equal(result.roundsWithBothReviewsInSpan, 1);
  assert.equal(result.sameDayBothReviews, 1);
  assert.equal(result.completeCalendarYears, 4);
  assert.equal(result.yearsWithout.eitherReview, 3);
  assert.deepEqual(result.longestNoReviewYearStreak, { from: 2028, through: 2029, years: 2 });
  assert.equal(result.lastPartialCalendarYear.counts.review15, 1);
});

test("The first modeled opening does not acquire old reviews, and a same-day close waits for a later opening", () => {
  const dates = Array.from({ length: 30 }, (_, i) => day(i));
  const market = [obs("2029-11-10", [15]), obs("2029-12-31", [10]), obs(day(0), [15, 20])];
  const [first] = fundingOpportunity(market, dates, day(0), day(29));
  assert.equal(first.completeMonths, 1);
  assert.equal(first.coverage.eitherReview.matchedFundingMonths, 1);
  assert.equal(first.coverage.eitherReview.cashArrivedOnOpeningWithReview, 0);
  const [withoutNew] = fundingOpportunity(market.slice(0, 2), dates, day(0), day(29));
  assert.equal(withoutNew.coverage.eitherReview.matchedFundingMonths, 0);
  assert.equal(withoutNew.coverage.reminder10.cashArrivedOnOpeningWithReview, 1);
});

test("A review first known at the original deadline is not an early release, and immature receipts stay out", () => {
  const dates = Array.from({ length: 30 }, (_, i) => day(i));
  const [first, mid] = fundingOpportunity([obs(day(21), [15])], dates, day(0), day(29));
  assert.equal(first.completeMonths, 1);
  assert.equal(first.coverage.review15.matchedFundingMonths, 0);
  assert.equal(mid.completeMonths, 0);
  assert.equal(mid.monthsWithoutFullWindow, 1);
  assert.equal(mid.coverage.eitherReview.fractionOfCompleteMonths, null);
});

test("Depth at funding uses the latest earlier close even when a newer same-day close crosses a threshold", () => {
  const dates = Array.from({ length: 30 }, (_, i) => day(i));
  const round = "2029-12-10";
  const market = [{ ...obs("2029-12-27", [15], round), depth: 16 },
    { ...obs("2029-12-31", [], round), depth: 12 }, { ...obs(day(0), [20], round), depth: 20 }];
  const [first] = fundingOpportunity(market, dates, day(0), day(29));
  assert.equal(first.depthAtArrival.monthsWithPriorClose, 1);
  assert.equal(first.depthAtArrival.byLevel[10].observationsAtDepth, 1);
  assert.equal(first.depthAtArrival.byLevel[15].observationsAtDepth, 0);
  assert.equal(first.depthAtArrival.byLevel[20].observationsAtDepth, 0);
  assert.equal(first.coverage.review20.matchedFundingMonths, 1);
});

test("Months in an existing drawdown count separately from its sole new crossing and one original market round", () => {
  const dates = Array.from({ length: 115 }, (_, i) => day(i));
  const round = "2029-11-20";
  const market = [{ ...obs("2029-12-31", [15], round), depth: 16 },
    { ...obs(day(20), [], round), depth: 17 }, { ...obs(day(53), [], round), depth: 16 }];
  const [first] = fundingOpportunity(market, dates, day(0), day(114));
  assert.equal(first.completeMonths, 4);
  const state = first.depthAtArrival.byLevel[15];
  assert.equal(state.observationsAtDepth, 4);
  assert.equal(state.observationsWithoutFreshCrossing, 3);
  assert.equal(state.observationsFromRoundsStartedEarlier, 4);
  assert.equal(state.distinctRounds, 1);
  assert.deepEqual(state.largestRound, { firstReminderDate: round, observations: 4, shareOfDepth: 1 });
});
