const test = require("node:test");
const assert = require("node:assert/strict");
const { priorCloseFeatures } = require("../lib/top-up-entry-payoff");
const { previousUsCloseFeatures, agreeOnAvailableWaits } = require("../lib/top-up-stale-close-features");

const market = Array.from({ length: 257 }, (_, i) => ({
  date: new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100 + i
}));

test("the previous-session view leaves the eligibility date intact and cannot read the withheld close", () => {
  const row = { date: market[254].date, priorCloseDate: market[253].date };
  const delayed = previousUsCloseFeatures(market)(row);
  const virtual = { date: market[253].date, priorCloseDate: market[252].date };
  assert.deepEqual(delayed, priorCloseFeatures(market)(virtual));
  const perturbed = market.map((item, i) => i >= 253 ? { ...item, adjustedClose: 1000 } : item);
  assert.notDeepEqual(priorCloseFeatures(perturbed)(row), priorCloseFeatures(market)(row));
  assert.deepEqual(previousUsCloseFeatures(perturbed)(row), delayed);
  assert.equal(row.date, market[254].date);
});

test("stale features refuse a stale or same-day anchor and require one extra warm-up session", () => {
  const features = previousUsCloseFeatures(market);
  assert.throws(() => features({ date: market[254].date, priorCloseDate: market[252].date }), /verified prior-close/);
  assert.throws(() => features({ date: market[254].date, priorCloseDate: market[254].date }), /verified prior-close/);
  assert.throws(() => features({ date: market[252].date, priorCloseDate: market[251].date }), /extra warm-up/);
});

test("a missing latest close never evaluates the fresh-close model", () => {
  const models = { fresh: () => assert.fail("Cannot use an unavailable close"), stale: () => 3, matched: () => 5 };
  assert.equal(agreeOnAvailableWaits(models, "stale", true), 0);
  assert.equal(agreeOnAvailableWaits(models, "stale", false), 3);
  assert.equal(agreeOnAvailableWaits({ ...models, matched: () => 0 }, "stale", false), 0);
});

test("when the latest close is known, agreement compares fresh with older features of the same fit", () => {
  const models = { fresh: () => 1, stale: () => 3, matched: () => assert.fail("Matched stale fit is not needed") };
  assert.equal(agreeOnAvailableWaits(models, "fresh", true), 0);
  assert.equal(agreeOnAvailableWaits(models, "fresh", false), 1);
  assert.equal(agreeOnAvailableWaits({ ...models, stale: () => 1 }, "fresh", true), 1);
  assert.throws(() => agreeOnAvailableWaits(models, "unknown", false), /known close availability/);
});
