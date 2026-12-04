const test = require("node:test");
const assert = require("node:assert/strict");
const { varianceFeatureMaps } = require("../lib/top-up-vxn-variance");
const { compareVariancePayoffs } = require("../lib/top-up-entry-payoff");

function fixture() {
  const start = Date.parse("2030-01-01");
  const market = Array.from({ length: 32 }, (_, i) => ({
    date: new Date(start + i * 86400000).toISOString().slice(0, 10), adjustedClose: Math.exp(i / 100)
  }));
  const observations = market.map(({ date }, i) => ({ date, value: 30 + i % 2 }));
  const rows = [{ date: market[30].date, priorCloseDate: market[29].date }];
  return { market, observations, rows, ranks: new Map([[rows[0].date, [80, 90]]]) };
}

test("the two variance terms use the same observation endpoint and annualized units", () => {
  const { market, observations, rows, ranks } = fixture();
  const date = rows[0].date;
  const result = varianceFeatureMaps(rows, market, { observations }, ranks);
  assert.deepEqual(result.implied.get(date), [900, 961]);
  assert.ok(Math.abs(result.gaps.get(date)[0] - (900 - 252)) < 1e-9);
  assert.ok(Math.abs(result.gaps.get(date)[1] - (961 - 252)) < 1e-9);
  market[29].adjustedClose *= 1.5;
  market[30].adjustedClose *= 2;
  const changed = varianceFeatureMaps(rows, market, { observations }, ranks);
  assert.equal(changed.gaps.get(date)[0], result.gaps.get(date)[0]);
  assert.notEqual(changed.gaps.get(date)[1], result.gaps.get(date)[1]);
});

test("missing or stale VXN data is not filled and a same-day equity close is rejected", () => {
  const { market, observations, rows, ranks } = fixture();
  observations.splice(28, 1);
  const result = varianceFeatureMaps(rows, market, { observations }, ranks);
  assert.deepEqual(result.implied.get(rows[0].date), [null, 961]);
  assert.throws(() => varianceFeatureMaps([{ ...rows[0], priorCloseDate: rows[0].date }], market,
    { observations }, ranks), /strictly prior/);
});

test("rank, implied and difference variants cannot fit or score different dates", () => {
  const observation = (date, i) => ({ date, i, x: [i], y: [0, i / 100, -0.1, 0] });
  const training = ["2030-01-01", "2030-02-01", "2031-01-01", "2032-01-01"].map(observation);
  const evaluation = { checked: ["2033-01-01", "2033-02-01", "2033-03-01"].map(observation) };
  const all = [...training, ...evaluation.checked];
  const pairs = (a) => new Map(all.map(({ date }, i) => [date, [a + i, a + i + 1]]));
  const ranks = pairs(70), implied = pairs(400), gaps = pairs(-50);
  ranks.delete("2033-02-01");
  implied.set("2030-02-01", [400, null]);
  gaps.delete("2033-03-01");
  const result = compareVariancePayoffs(training, evaluation, ranks, { implied, gaps }, true);
  assert.equal(result.trainingBeforeMatch, 4);
  assert.equal(result.matchedTrainingLots, 3);
  assert.equal(result.evaluationBeforeMatch.checked, 3);
  for (const key of ["vxnRank", "impliedVariance", "varianceGap"]) {
    assert.equal(result[key].evaluation.checked.matchedLots, 1);
    assert.deepEqual(result[key].evaluation.checked.priceOnly, result.vxnRank.evaluation.checked.priceOnly);
  }
});
