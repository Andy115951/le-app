const test = require("node:test");
const assert = require("node:assert/strict");
const { consensusChoices, onePerTwelveMonths, priceSparseFriction } = require("../lib/top-up-day28-sparse-consensus");
const mock = (intercepts) => ({ center: [0], scale: [1], intercepts, coefficients: intercepts.map(() => [0]) });

test("a common positive delay can beat abstention even when exact favorite lags disagree", () => {
  const model = { all: mock([0, 0.3, 0.2]), folds: [mock([0, -0.1, 0.15])] };
  assert.deepEqual(consensusChoices(model, [0], [0, 1, 3]), { all: 1, unanimous: 0, maximin: 3 });
  assert.equal(consensusChoices(model, [0], [0, 1, 3], 0.16).maximin, 0);
});

test("a sparse wait never replaces a past decision and releases its slot exactly twelve months later", () => {
  const receipts = ["2020-01", "2020-03", "2020-12", "2021-01", "2021-02", "2022-01"]
    .map((month, i) => ({ nominal: month + "-28", lag: i + 1 }));
  assert.deepEqual(onePerTwelveMonths(receipts), [1, 0, 0, 4, 0, 6]);
  assert.deepEqual(onePerTwelveMonths(receipts.slice(0, 3)), [1, 0, 0]);
  assert.throws(() => onePerTwelveMonths(receipts.toReversed()), /chronological/);
});

test("execution premium is only charged on moved fills and vanishes if quota masks the wait", () => {
  const protocol = { reservePercent: 50, purchaseFeeBps: 0 }, lot = 4000;
  const amounts = (quota) => Array.from({ length: 3 }, (_, i) => ({
    date: "2020-02-0" + (i + 1), i, headroom: quota[i], nav: 1, minOrderCents: 100, deposit: i === 0
  }));
  const score = priceSparseFriction(amounts([4000, 4000, 4000]), lot, protocol, [1]);
  assert.equal(score.grossPercent, 0);
  assert.ok(Math.abs(score.netAt10BpsPercent - (-50 * 10 / 10010)) < 1e-9);
  assert.equal(score.netAt10BpsWithoutBestWaitPercent, 0);
  assert.equal(priceSparseFriction(amounts([0, 4000, 4000]), lot, protocol, [1]).netAt10BpsPercent, 0);
});
