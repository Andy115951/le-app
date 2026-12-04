const assert = require("node:assert/strict");
const { test } = require("node:test");
const { prepareLearnedRelease } = require("../lib/top-up-review-stage-learned-release");

test("the frozen checkpoint fit ignores later NAV labels and never waits after a missed cutoff", () => {
  const market = Array.from({ length: 2400 }, (_, i) => ({
    date: new Date(Date.UTC(2009, 0, i + 1)).toISOString().slice(0, 10),
    adjustedClose: 100 + i / 100 + Math.sin(i / 5)
  }));
  const rows = market.map((row, i) => ({ date: row.date, priorCloseDate: market[i - 1]?.date,
    nav: 1 + i / 10000 + Math.cos(i / 9) / 20, headroom: 100, minOrderCents: 1 }))
    .filter(({ date }) => date >= "2011-01-01");
  const model = prepareLearnedRelease(market, rows, 10);
  const altered = prepareLearnedRelease(market, rows.map((row) => row.date < model.labelCeiling ? row : { ...row, nav: row.nav * 50 }), 10);
  const span = rows.filter(({ date }) => date >= "2015-01-03").slice(0, 8);
  const time = { span, receiptIndices: [0] };
  assert.equal(model.status, "trained");
  assert.equal(model.lastLabel, "2014-12-17");
  assert.equal(altered.matchedTrainingLots, model.matchedTrainingLots);
  for (const id of model.ids) for (const frozen of [false, true]) {
    assert.deepEqual(model.run(time, [span[0].date], 100, {}, id, frozen),
      altered.run(time, [span[0].date], 100, {}, id, frozen));
    assert.deepEqual(model.run(time, ["2015-01-02"], 100, {}, id, frozen).amounts, [100, 0, 0, 0, 0, 0, 0, 0]);
    assert.equal(model.run(time, [span[0].date], 100, {}, id, frozen, true).amounts[0], 50);
    assert.equal(model.run(time, ["2015-01-02"], 100, {}, id, frozen, true).amounts[0], 100);
  }
  const invalid = [{ ...span[0], priorCloseDate: span[0].date }, ...span.slice(1)];
  assert.throws(() => model.run({ span: invalid, receiptIndices: [0] }, [span[0].date], 100, {}, "nav:0", false),
    /latest strictly prior close/);
  assert.equal(prepareLearnedRelease(market, rows.filter(({ date }) => date >= "2012-01-01"), 10).status, "insufficient_training");
  const conditioned = prepareLearnedRelease(market, rows, 10, true);
  assert.ok(conditioned.regimeTraining.all.trainingLots > model.matchedTrainingLots);
  assert.equal(conditioned.regimeTraining.deep.trainingLots, 0);
  assert.equal(conditioned.regimeTraining.deep.lastLabel, null);
  assert.ok(conditioned.ids.includes("regime:all:0"));
  assert.equal(conditioned.ids.some((id) => id.startsWith("regime:deep:")), false);
  assert.equal(conditioned.regimeTraining.all.lastLabel, "2014-12-17");
});
