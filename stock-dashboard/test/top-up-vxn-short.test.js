const assert = require("node:assert/strict");
const test = require("node:test");
const { annotatePriorVxn, matchedStrata } = require("../lib/top-up-vxn-short");

const market = Array.from({ length: 800 }, (_, i) => ({
  date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100
}));
const observations = market.map(({ date }, i) => ({ date, value: i === 599 || i === 600 ? 80 : 20 }));
const row = { from: market[600].date, priorCloseDate: market[599].date };
const bounds = { from: market[600].date, through: market[799].date };

test("VXN rank excludes its own value; conservative lag never reads the latest session or fills an absent reading", () => {
  const [read] = annotatePriorVxn([row], market, observations, bounds);
  assert.deepEqual(read.ranks, [0, 100]);
  const future = observations.map((v, i) => i >= 600 ? { ...v, value: 900 } : v);
  assert.deepEqual(annotatePriorVxn([row], market, future, bounds), [read]);
  const missing = observations.filter((_, i) => i !== 598);
  assert.deepEqual(annotatePriorVxn([row], market, missing, bounds)[0].ranks, [null, 100]);
  assert.throws(() => annotatePriorVxn([{ ...row, priorCloseDate: row.from }], market, observations, bounds),
    /cannot use the modeled dealing day's information/);
});

test("calendar holes must be explicitly identified rather than silently aligning VXN by row number", () => {
  const absent = market[580].date;
  const partial = market.filter(({ date }) => date !== absent);
  assert.throws(() => annotatePriorVxn([row], partial, observations, bounds), /does not align/);
  assert.deepEqual(annotatePriorVxn([row], partial, observations, { ...bounds, vxnNonSessionDates: [absent] })[0].ranks, [0, 100]);
});

test("high-minus-other only compares groups matched on the same episode, depth bracket and prior direction", () => {
  const lot = (edge, episode, depth, drop, high) => ({ edge, episode, lockedEpisode: depth,
    bucket: drop ? "drop" : "other", ranks: high ? [95, 95] : [65, 65] });
  const lots = [
    lot(2, "a", 10, true, true), lot(1, "a", 10, true, false),
    lot(100, "a", 11, false, true),
    lot(3, "b", 22, false, true), lot(3, "b", 27, false, false),
    lot(4, "c", 40, true, false)
  ];
  assert.deepEqual(matchedStrata(lots, 0), { pairedStrata: 2, pairedEpisodes: 2, equalEpisodeHighMinusOtherPoints: 0.5 });
  assert.equal(matchedStrata(lots.slice(1, 3), 0).equalEpisodeHighMinusOtherPoints, null);
});
