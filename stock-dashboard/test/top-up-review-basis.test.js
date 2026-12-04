const assert = require("node:assert/strict");
const test = require("node:test");
const { pairedReviewBasis, compareFundCalendar } = require("../lib/top-up-review-basis");
const { attachShortWaitSignals } = require("../lib/top-up-short-wait");

const protocol = { waitSessions: 22, reservePercent: 50, budgetCents: 400, purchaseFeeBps: 0 };
const date = (i) => new Date(Date.UTC(2030, 0, 1 + i)).toISOString().slice(0, 10);
const closes = [100, 95, 89, 84];
const market = Array.from({ length: 40 }, (_, i) => ({ date: date(i), adjustedClose: closes[i] ?? 82 }));
const days = attachShortWaitSignals(market.slice(2).map(({ date: day }) => ({ date: day, nav: day === date(5) ? 80 : 100,
  minOrderCents: 100, headroom: 400 })), market);

test("change only settlement prices and fail closed on a missing valuation date", () => {
  const valuations = new Map(days.map(({ date: day }) => [day, day === date(5) ? 125 : 100]));
  const [row] = pairedReviewBasis(days, market, valuations, protocol);
  assert.equal(row.date, date(4));
  assert.equal(row.triggerDate, date(3));
  assert.equal(row.markDate, date(26));
  assert.equal(row.level, 15);
  assert.equal(row.drop, true);
  assert.equal(row.actualPercent, 12.5);
  assert.ok(Math.abs(row.xndxPercent - -10) < 1e-8);
  valuations.delete(date(6));
  assert.throws(() => pairedReviewBasis(days, market, valuations, protocol), /matching total-return value/);
});

test("calendar comparison matches review identity, not order date or drawdown level alone", () => {
  const join = { episode: "2020-03-01", level: 20, triggerDate: "2020-03-04", drop: true };
  const us = [{ ...join, date: "2020-03-05", actualPercent: 3.5, xndxPercent: 4 }];
  const fund = [{ ...join, date: "2020-03-06", actualPercent: 2.5, xndxPercent: 2, drop: false },
    { ...join, triggerDate: "2020-03-06", date: "2020-03-08", actualPercent: 99, xndxPercent: 100 }];
  const result = compareFundCalendar(fund, us);
  assert.deepEqual(result.all, { matchedReviews: 1, episodes: 1, differentEntryDates: 1, differentDropSignals: 1,
    usXndxPercent: 4, fundCalendarXndxPercent: 2, fundActualNavPercent: 2.5,
    calendarAndInformationPoints: -2, actualNavMinusFundXndxPoints: 0.5 });
  assert.equal(result.without2020.fundActualNavPercent, null);
  assert.equal(result.usOnlyReviewsInFundEpisodes.length, 0);
  assert.deepEqual(result.fundOnlyReviews, [{ date: "2020-03-08", level: 20, episode: "2020-03-01", triggerDate: "2020-03-06" }]);
});
