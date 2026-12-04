const assert = require("node:assert/strict");
const test = require("node:test");
const { attachStressStates, buildStressShortStudy, groupStress } = require("../lib/top-up-stress-short");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const dates = Array.from({ length: 900 }, (_, i) => new Date(Date.UTC(2029, 0, i + 1)).toISOString().slice(0, 10))
  .filter((date) => ![0, 6].includes(new Date(date).getUTCDay()));
const market = dates.map((date, i) => ({ date, adjustedClose: i === 275 ? 85 : i > 275 && i < 290 ? 90 : 100 }));

test("only the latest earlier Nasdaq close can classify a sharp drop in a drawdown episode", () => {
  const before = { date: market[275].date, nav: 1.2 };
  const after = { date: market[276].date, nav: 0.8 };
  const states = attachStressStates([before, after], market);
  assert.equal(states[0].bucket, "neither");
  assert.equal(states[0].episode, null);
  assert.equal(states[1].bucket, "drop");
  assert.equal(states[1].episode, market[275].date);
  assert.ok(Math.abs(states[1].trailing252 - 15) < 1e-9);
  assert.deepEqual(attachStressStates([before, after], market.slice(0, 276)), states);
});

test("episode weighting and dates do not count repeated sample prices as independent rebounds", () => {
  const groups = groupStress([
    { from: "2040-01-02", mark: "2040-01-18", episode: "2040-01-01", edge: 3 },
    { from: "2040-01-09", mark: "2040-01-25", episode: "2040-01-01", edge: 3 },
    { from: "2040-02-08", mark: "2040-03-02", episode: "2040-02-01", edge: -1 }
  ]);
  assert.equal(groups.triggeredLots, 3);
  assert.equal(groups.episodes, 2);
  assert.equal(groups.nonoverlappingWindows, 2);
  assert.equal(groups.lotMeanPercent, 5 / 3);
  assert.equal(groups.meanPerEpisodePercent, 1);
  assert.deepEqual(groups.leaveOneEpisodeOutRangePercent, [-1, 3]);
});

test("stress replays score the same decision dates for index and fund even with different NAV marks", () => {
  const input = { protocol, market, from: "2030-01-01", through: "2031-03-01" };
  const asIndex = buildStressShortStudy(input);
  const asFund = buildStressShortStudy({ ...input, nav: market.map(({ date }) => ({ date, nav: 1.2 })) });
  const a = asIndex.hypotheticalDailyReview.lockedEpisode, b = asFund.hypotheticalDailyReview.lockedEpisode;
  assert.equal(a.stress.triggeredLots, b.stress.triggeredLots);
  assert.equal(a.stress.triggeredLots, 1);
  assert.equal(a.stress.episodes, 1);
  assert.equal(b.stress.lotMeanPercent, 0);
});
