const assert = require("node:assert/strict");
const test = require("node:test");
const { auditEarlierReviewRelease, THROUGH } = require("../lib/qdii-earlier-review-release");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const market = [];
for (let t = Date.parse("1986-01-02"); t <= Date.parse(THROUGH); t += 86_400_000) {
  const day = new Date(t);
  if (day.getUTCDay() % 6 === 0) continue;
  const date = day.toISOString().slice(0, 10);
  market.push({ date, adjustedClose: date === "1999-12-31" ? 200 : date === "2011-08-08" ? 84 : 100 });
}
const nav = market.filter(({ date }) => date >= "2010-04-29").map(({ date }) => ({ date, nav: date === "2011-08-10" ? 0.95 : 1 }));

test("a local-only fund review does not add a round to the historical record-peak rule", () => {
  const result = auditEarlierReviewRelease({ market, nav, protocol });
  assert.deepEqual(result.global, []);
  assert.deepEqual(result.localOnly, [{ date: "2011-08-08", episode: "2011-08-08", level: 15 }]);
  const [small, large] = result.grid;
  const sample = small.scenarios["constant200-fundNav"];
  assert.deepEqual(sample.reviewed[0].entries, ["2011-08-09"]);
  assert.deepEqual(sample.reviewed, small.scenarios["constant200-usdNdx"].reviewed);
  assert.ok(sample.fixed.results[1].releaseRule[0].percent > 0);
  assert.equal(sample.fixed.results[1].releaseRule[1].percent, 0);
  assert.equal(large.scenarios["constant200-fundNav"].execution["wait:1"].timely.unchanged, 1);
});

test("shortening the Nasdaq lookback or truncating the fixed mark input does not create new reviews", () => {
  assert.throws(() => auditEarlierReviewRelease({ market: market.slice(1), nav, protocol }), /full Nasdaq history/);
  assert.throws(() => auditEarlierReviewRelease({ market, nav: nav.slice(0, -1), protocol }), /fixed 2011 to 2014 interval/);
});
