const assert = require("node:assert/strict");
const test = require("node:test");
const { trackingDirection } = require("../lib/top-up-five-day-tracking");
const { learnConditionalLag, scoreConditionalLag, scoreEarlierConditionalLag } = require("../lib/top-up-five-day-conditioning");
const { learnFiveDayRegime } = require("../lib/top-up-five-day-regime");

const date = (i) => new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10);
const create = (length, value) => Array.from({ length }, (_, i) => ({ date: date(i), ...value(i) }));

test("the residual removes both the aligned total return and currency change", () => {
  const market = create(36, () => ({ adjustedClose: 100 }));
  const gross = create(36, (i) => ({ adjustedClose: 100 * 1.01 ** i }));
  const rates = create(36, (i) => ({ cnyPerUsd: 6 * 1.02 ** i }));
  const run = (trackingFactor) => trackingDirection({ market, gross, rates, bufferDays: 14,
    nav: create(36, (i) => ({ nav: (1.01 * 1.02 * trackingFactor) ** i })) })({ date: date(30) });
  assert.equal(run(1), "notAboveBenchmark");
  assert.equal(run(1.005), "aboveBenchmark");
  assert.equal(run(0.995), "notAboveBenchmark");
});

test("the publication buffer prevents leakage, and missing endpoint prices do not shift the window", () => {
  const market = create(36, () => ({ adjustedClose: 100 }));
  const gross = create(36, () => ({ adjustedClose: 100 }));
  const rates = create(36, () => ({ cnyPerUsd: 6 }));
  const nav = create(36, (i) => ({ nav: i === 16 ? 110 : i > 16 ? 40 : 100 }));
  const score = (bufferDays, altered = {}) => trackingDirection({ market, gross, rates, nav, bufferDays, ...altered })({ date: date(30) });
  assert.equal(score(14), "aboveBenchmark");
  assert.equal(score(21), "notAboveBenchmark");
  assert.equal(score(14, { nav: nav.slice(0, 17), rates: rates.slice(0, 17) }), "aboveBenchmark");
  assert.equal(score(14, { rates: rates.filter((row) => row.date !== date(16)) }), null);
  assert.equal(score(14, { gross: gross.filter((row) => row.date !== date(11)) }), null);
  assert.throws(() => score(0), /fixed FX publication buffer/);
});

test("the backcast rejects touching or forged training bounds without weakening forward scoring", () => {
  const protocol = { budgetCents: 300, purchaseFeeBps: 0, reservePercent: 50 };
  const direction = () => "down", indicator = () => "aboveBenchmark";
  const plan = (year) => Array.from({ length: 6 }, (_, i) => ({ i, date: date(i).replace("2030", year), headroom: 300,
    nav: 100 + i, deposit: i === 0 }));
  const earlier = plan("2029"), training = plan("2030"), parent = learnFiveDayRegime(training, direction, protocol);
  const model = learnConditionalLag(training, parent, direction, indicator, ["aboveBenchmark", "notAboveBenchmark"], protocol);
  const run = (evaluation, claimedTraining = training) => scoreEarlierConditionalLag({ model, training: claimedTraining,
    plan: evaluation, direction, indicator, protocol });
  assert.throws(() => scoreConditionalLag(model, earlier, direction, indicator, protocol), /must end before/);
  assert.throws(() => run(training), /entirely earlier/);
  assert.throws(() => run(earlier, plan("2031")), /known training interval/);
  assert.equal(run(earlier).scope, "reverse_time_sensitivity_not_tradeable");
  assert.equal(run(earlier).principalCents, 300);
});
