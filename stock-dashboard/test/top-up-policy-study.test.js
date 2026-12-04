const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpPolicyStudy, selectFunding, technicalFeatures, planOrders, scoreOrders, calendarOrders } =
  require("../lib/top-up-policy-study");

test("funding decisions share one prospective schedule and a 63-session cooldown", () => {
  const rows = [[1, 11], [32, 20], [64, 13], [100, 9], [120, 17], [145, 16]].map(([index, drawdown]) =>
    ({ date: "2031-01-01", index, drawdown }));
  assert.deepEqual(selectFunding(rows, 10, "2030", "2032").map((x) => x.index), [1, 64, 145]);
  assert.deepEqual(selectFunding(rows, 15, "2030", "2032").map((x) => x.index), [32, 120]);
});

test("MACD and trailing realized volatility do not use subsequent closes", () => {
  const prefix = Array.from({ length: 50 }, (_, i) => 100 + Math.sin(i) + i * 0.3);
  const a = technicalFeatures(prefix);
  assert.deepEqual(technicalFeatures([...prefix, 3, 300, 4]).slice(0, prefix.length), a);
  const scaled = technicalFeatures(prefix.map((x) => 10 * x));
  assert.ok(Math.abs(a[49].normalizedMacdHistogram - scaled[49].normalizedMacdHistogram) < 1e-12);
  assert.ok(Math.abs(a[49].volatility - scaled[49].volatility) < 1e-12);
  assert.ok(a[49].volatility > 0);
  assert.equal(a[19].volatility, null);
});

test("a signal can only trade at the next close and all policies spend equal principal by the deadline", () => {
  const features = Array.from({ length: 315 }, () => ({ normalizedMacdHistogram: -1, volatility: 1 }));
  features[280].normalizedMacdHistogram = 0.1;
  features[282].volatility = 0.5;
  const event = { index: 273, episode: "known", drawdown: 15 };
  const watch = [
    { index: 279, episode: "other", drawdown: 25 },
    { index: 280, episode: "known", drawdown: 19 },
    { index: 282, episode: "known", drawdown: 20 }
  ];
  const orders = planOrders(event, watch, features);
  assert.deepEqual(orders, {
    immediate: [[274, 1]], fixedSplit: [[274, 0.5], [296, 0.5]],
    macdSplit: [[274, 0.5], [281, 0.5]], volatilitySplit: [[274, 0.5], [283, 0.5]],
    deeperSplit: [[274, 0.5], [283, 0.5]]
  });
  for (const plan of Object.values(orders)) assert.equal(plan.reduce((sum, [, cash]) => sum + cash, 0), 1);
});

test("cash stays in the risk denominator and may accrue interest while waiting", () => {
  const prices = [100, 80, 110];
  const now = scoreOrders([[0, 1]], prices, 0, 2, 0);
  const split = scoreOrders([[0, 0.5], [2, 0.5]], prices, 0, 2, 0);
  assert.ok(Math.abs(now.returnPercent - 10) < 1e-10);
  assert.ok(Math.abs(now.worstFromFundingPercent + 20) < 1e-10);
  assert.ok(Math.abs(split.returnPercent - 5) < 1e-10);
  assert.ok(Math.abs(split.worstFromFundingPercent + 10) < 1e-10);
  assert.ok(scoreOrders([[0, 0.5], [2, 0.5]], prices, 0, 2, 3).returnPercent > split.returnPercent);
});

test("a monthly arrival uses only its own future timebox, even if no drawdown occurs", () => {
  const prices = Array(300).fill(100);
  prices[260] = 90;
  prices[263] = 85;
  assert.deepEqual(calendarOrders(prices, 255), { atArrival: [[256, 1]], waitFor10: [[261, 1]], waitFor15: [[264, 1]] });
  assert.deepEqual(calendarOrders(prices, 270), { atArrival: [[271, 1]], waitFor10: [[293, 1]], waitFor15: [[293, 1]] });
});

test("maturity and period boundaries apply to all strategies on the same dates", () => {
  const sessions = Array.from({ length: 1600 }, (_, i) => ({
    date: new Date(Date.UTC(2001, 0, 1 + i)).toISOString().slice(0, 10), adjustedClose: i % 100 < 30 ? 85 : 100
  }));
  const options = { sessions, developmentStart: sessions[255].date, testStart: sessions[650].date,
    confirmationStart: sessions[1000].date, signalEnd: sessions[1300].date, evaluationEnd: sessions[1440].date };
  const result = buildTopUpPolicyStudy(options);
  const [six, year] = result.horizons;
  assert.ok(six.pooledAfterDevelopment.fundingWindows > 0);
  assert.ok(six.calendarFunding.pooledAfterDevelopment.fundingMonths > year.calendarFunding.pooledAfterDevelopment.fundingMonths);
  const later = sessions.map((row, i) => i > 1440 ? { ...row, adjustedClose: 10 } : row);
  assert.deepEqual(buildTopUpPolicyStudy({ ...options, sessions: later }), result);
});
