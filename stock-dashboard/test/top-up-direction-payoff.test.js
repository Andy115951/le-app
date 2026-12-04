const test = require("node:test");
const assert = require("node:assert/strict");
const { fitDirectionPayoffs, estimateDirectionPayoffs, chooseDirectionWait } = require("../lib/top-up-direction-payoff");
const { fillTrace } = require("../lib/top-up-burst-study");

const lags = [0, 5];
const acrossYears = (rows) => [2020, 2021, 2022].flatMap((year) => rows.map(({ x, y }, i) =>
  ({ date: `${year}-01-0${i + 1}`, x: [x], y: [0, y] })));

test("a high win rate is insufficient when non-wins have much larger magnitudes", () => {
  const samples = acrossYears([{ x: 0, y: 1 }, { x: 0, y: 1 }, { x: 0, y: -4 }]);
  const fit = fitDirectionPayoffs(samples, lags);
  const result = estimateDirectionPayoffs(fit, [0]);
  assert.equal(result[0], 0);
  assert.ok(Math.abs(fit.components[1].rate - 2 / 3) < 1e-12);
  assert.ok(Math.abs(result[1] + 2 / 3) < 1e-12);
  assert.equal(chooseDirectionWait(fit, [0], 0, lags), 0);
});

test("changing prior features changes the fitted odds and gross edge, not the fitted gain and loss sizes", () => {
  const samples = acrossYears([{ x: -1, y: -1 }, { x: 1, y: 1 }]);
  const fit = fitDirectionPayoffs(samples, lags);
  assert.ok(estimateDirectionPayoffs(fit, [-1])[1] < 0);
  assert.ok(estimateDirectionPayoffs(fit, [1])[1] > 0.1);
  assert.equal(chooseDirectionWait(fit, [-1], 0.1, lags), 0);
  assert.equal(chooseDirectionWait(fit, [1], 0.1, lags), 5);
  assert.equal(chooseDirectionWait(fit, [1], 1, lags), 0);
});

test("a one-day half-lot wait cannot alter fills when its immediate half covers first-day headroom", () => {
  const plan = [4000, 20000, 20000, 20000, 20000].map((headroom, i) => ({
    i, headroom, nav: 1 + i, minOrderCents: 100, deposit: i === 0
  }));
  const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
  const earliest = fillTrace(plan, 80000, protocol, [0]);
  assert.equal(earliest.invested, 80000);
  assert.deepEqual(fillTrace(plan, 80000, protocol, [1]), earliest);
});
