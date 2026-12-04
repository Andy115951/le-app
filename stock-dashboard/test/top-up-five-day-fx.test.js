const assert = require("node:assert/strict");
const test = require("node:test");
const { fxDirection, fxMove, learnFxAdjustment, scoreFxAdjustment } = require("../lib/top-up-five-day-fx");
const { learnFiveDayRegime } = require("../lib/top-up-five-day-regime");

const date = (year, i) => new Date(Date.UTC(year, 0, i + 1)).toISOString().slice(0, 10);
const protocol = { budgetCents: 400, reservePercent: 50, purchaseFeeBps: 0 };

test("FX moves never read observations inside their publication buffer and reject stale history", () => {
  const rates = [6, 6, 6, 6, 6, 7, 4, 6].map((cnyPerUsd, i) => ({ date: date(2030, i), cnyPerUsd }));
  const run = (lag, i) => fxDirection(rates, lag)({ date: date(2030, i) });
  assert.equal(run(14, 19), "usdUp");
  assert.equal(run(14, 20), "usdNotUp");
  assert.equal(run(21, 19), null);
  assert.equal(run(14, 31), null);
  assert.throws(() => fxDirection([...rates, rates.at(-1)], 14), /ordered positive/);
  const move = fxMove(rates, 14);
  assert.equal(move({ date: date(2030, 19) }), 100 * Math.log(7 / 6));
  assert.equal(move({ date: date(2030, 20) }), 100 * Math.log(4 / 6));
  assert.equal(move({ date: date(2030, 31) }), null);
});

test("a sparse FX split falls back to the unchanged parent for the whole group", () => {
  const direction = () => "down";
  const states = (row) => row.fx;
  const plan = (year, n) => Array.from({ length: n }, (_, lot) => Array.from({ length: 6 }, (_, j) => {
    const i = lot * 6 + j, fx = lot < 12 ? "usdUp" : lot < 24 ? "usdNotUp" : null;
    return { date: date(year, i), i, headroom: 400, deposit: j === 0, fx, nav: j === 5 ? (fx === "usdUp" ? 5 : 20) : 10 };
  })).flat();
  const sparse = plan(2030, 23), full = plan(2030, 24), held = plan(2031, 25);
  const learn = (training) => learnFxAdjustment(training, learnFiveDayRegime(training, direction, protocol), direction, states, protocol);
  const score = (model) => scoreFxAdjustment(model, held, direction, states, protocol);
  const sparseModel = learn(sparse), fullModel = learn(full);
  assert.equal(sparseModel.splits.down.active, false);
  assert.equal(sparseModel.splits.down.cells.usdNotUp.lots, 11);
  assert.equal(score(sparseModel).changed, 0);
  assert.equal(score(sparseModel).incrementPoints, 0);
  assert.equal(fullModel.splits.down.active, true);
  assert.equal(fullModel.splits.down.cells.usdUp.lag, 5);
  assert.equal(fullModel.splits.down.cells.usdNotUp.lag, 0);
  assert.equal(score(fullModel).changed, 12);
  assert.equal(score(fullModel).covered, 24);
  assert.equal(score(fullModel).principalCents, 10000);
  assert.ok(score(fullModel).incrementPoints > 0);
  assert.throws(() => scoreFxAdjustment(fullModel, full, direction, states, protocol), /must end before/);
});
