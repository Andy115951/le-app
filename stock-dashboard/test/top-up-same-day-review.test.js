const assert = require("node:assert/strict");
const test = require("node:test");
const { buildSameDayReviewStudy, sameDayLags } = require("../lib/top-up-same-day-review");

test("only new funds with a qualifying known review change their release lag", () => {
  const days = [{ deposit: false, hits: new Set([20]) }, { deposit: true, hits: new Set([10]) },
    { deposit: true, hits: new Set([15, 20]) }, { deposit: true, hits: new Set() }];
  assert.deepEqual(sameDayLags(days, [22, 10, 4], [15, 20]), [22, 0, 4]);
  assert.deepEqual(sameDayLags(days, [22, 10, 4], [10, 15, 20]), [0, 0, 4]);
  assert.throws(() => sameDayLags(days, [22, 10, null], [15, 20]), /settled lag/);
});

test("a prior close hitting both reviews changes only the modeled same-day allocation", () => {
  const market = Array.from({ length: 365 * 12 }, (_, i) => {
    const date = new Date(Date.UTC(2028, 0, i + 1)).toISOString().slice(0, 10);
    return { date, adjustedClose: date === "2031-02-28" ? 75 : 100 };
  }).filter(({ date }) => ![0, 6].includes(new Date(date).getUTCDay()));
  const nav = market.map(({ date }, i) => ({ date, nav: 1 + i / 10000 }));
  const report = buildSameDayReviewStudy({ market, nav, fromYear: 2030, testYear: 2034, confirmationYear: 2036,
    through: market.at(-1).date, waitSessions: 22 });
  const { paydays } = report.horizons[0];
  assert.equal(paydays[1].rolling.policies.review15And20.uniqueChangedFundingDates, 1);
  assert.ok(paydays[1].rolling.policies.review15And20.meanChangeBps > 0);
  assert.equal(paydays[7].rolling.policies.review15And20.uniqueChangedFundingDates, 0);
  assert.equal(paydays[7].rolling.policies.review15And20.meanChangeBps, 0);
});
