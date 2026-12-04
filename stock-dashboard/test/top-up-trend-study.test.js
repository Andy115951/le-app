const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpTrendStudy, completedMonthTrend, firstReviewSignals, planTrendOrders } =
  require("../lib/top-up-trend-study");

test("10% does not fund an order; touches persist until recovery and same-day crossings combine", () => {
  const sessions = [100, 90, 85, 84, 88, 80, 76, 98, 79, 100, 79, 76].map((adjustedClose, index) =>
    ({ date: String(index), adjustedClose }));
  assert.deepEqual(firstReviewSignals(sessions, "history"), [
    { index: 2, date: "2", episode: "1", level: 15, combined: false },
    { index: 5, date: "5", episode: "1", level: 20, combined: false },
    { index: 10, date: "10", episode: "10", level: 20, combined: true }
  ]);
});

test("a left-censored rolling drawdown cannot produce a spurious first touch", () => {
  const prices = [...Array(252).fill(100), 89, 79, 100, 80];
  const sessions = prices.map((adjustedClose, index) => ({ date: String(index), adjustedClose }));
  assert.deepEqual(firstReviewSignals(sessions, "rolling252").map(({ level, index }) => [level, index]), [[20, 255]]);
});

test("monthly trend excludes the unfinished current month, even when a later file includes its last close", () => {
  const sessions = Array.from({ length: 12 }, (_, i) => ({
    date: "2001-" + String(i + 1).padStart(2, "0") + "-20", adjustedClose: i === 9 ? 10 : i === 10 ? 200 : 100
  }));
  const regimes = completedMonthTrend(sessions);
  assert.deepEqual(completedMonthTrend(sessions.slice(0, 11)), regimes.slice(0, 11));
  assert.equal(regimes[9], null);
  assert.deepEqual(regimes[10], { observedOn: "2001-10-20", above: false });
  assert.deepEqual(regimes[11], { observedOn: "2001-11-20", above: true });
});

test("all rule arms use identical principal and the same deadline; confirmation trades only at the declared lag", () => {
  const trend = Array(40).fill({ above: false });
  trend[8] = { above: true };
  const orders = planTrendOrders(2, trend, 3);
  assert.deepEqual(orders, {
    immediate: [[5, 1]], fixedDelay: [[27, 1]], trendDelay: [[11, 1]],
    fixedSplit: [[5, 0.5], [27, 0.5]], trendSplit: [[5, 0.5], [11, 0.5]]
  });
  assert.deepEqual(planTrendOrders(2, [], 3).trendDelay, orders.immediate);
  assert.deepEqual(planTrendOrders(8, trend, 3).trendSplit, [[11, 1]]);
  trend[8] = { above: false };
  trend[25] = { above: true };
  const wait = planTrendOrders(2, trend, 3);
  assert.deepEqual(wait.trendDelay, wait.fixedDelay);
  assert.deepEqual(wait.trendSplit, wait.fixedSplit);
  for (const legs of Object.values(orders)) assert.equal(legs.reduce((sum, [, principal]) => sum + principal, 0), 1);
});

function scenario() {
  const sessions = Array.from({ length: 2400 }, (_, i) => ({
    date: new Date(Date.UTC(2000, 0, 1 + i)).toISOString().slice(0, 10), adjustedClose: 100
  }));
  for (const start of [300, 980, 1090, 1600, 2000, 2240]) {
    sessions[start].adjustedClose = 89;
    sessions[start + 1].adjustedClose = 85;
    sessions[start + 2].adjustedClose = 80;
  }
  return { sessions, developmentStart: sessions[260].date, testStart: sessions[1000].date,
    confirmationStart: sessions[1650].date, signalEnd: sessions[2320].date, evaluationEnd: sessions[2360].date };
}

test("maturity, full-episode boundaries, and disjoint scoring apply before policy selection", () => {
  const cfg = scenario();
  cfg.sessions[1003].adjustedClose = 79;
  for (let i = 983; i < 1003; i++) cfg.sessions[i].adjustedClose = 95;
  const report = buildTopUpTrendStudy(cfg);
  const [six, year] = report.horizons;
  assert.equal(six.holdout.episodes, 3);
  assert.equal(year.holdout.episodes, 3);
  assert.equal(year.holdout.reviews, 6);
  assert.equal(year.disjointHoldout.reviews, 3);
  assert.equal(year.periods.development.episodes, 1);
  assert.equal(year.periods.test.episodes, 1);
  assert.equal(year.periods.confirmation.episodes, 1);
  assert.equal(year.unmaturedReviews, 2);
  assert.ok(year.holdoutReviews.every(({ episode }) => episode >= cfg.testStart));
  assert.deepEqual(year.holdoutReviews[0].policies.immediate.orders, [{ tradeDate: cfg.sessions[1092].date, fraction: 1 }]);
  assert.equal(year.holdoutReviews[0].policies.fixedSplit.orders[1].tradeDate, cfg.sessions[1114].date);
  assert.equal(year.holdout.policies.immediate.returnDeltaPoints.mean, 0);
  assert.deepEqual(report.assessment, { status: "insufficient_episodes", candidates: [] });

  const extended = cfg.sessions.map((session, i) => i <= 2360 ? session : { ...session, adjustedClose: 1 });
  assert.deepEqual(buildTopUpTrendStudy({ ...cfg, sessions: extended }), report);
});

test("series validation fails closed rather than inventing prices or filling missing history", () => {
  const cfg = scenario();
  assert.throws(() => buildTopUpTrendStudy({ ...cfg, sessions: cfg.sessions.slice(100) }), /252 warmup/);
  assert.throws(() => buildTopUpTrendStudy({ ...cfg, sessions: cfg.sessions.slice(0, 2300) }), /price coverage/);
  assert.throws(() => buildTopUpTrendStudy({ ...cfg, executionLagSessions: 0 }), /execution lag/);
  cfg.sessions[300].adjustedClose = 0;
  assert.throws(() => buildTopUpTrendStudy(cfg), /positive adjusted closes/);
});

test("a candidate needs gains across both eras, both horizons and the non-overlapping subset", () => {
  const sessions = Array.from({ length: 5700 }, (_, i) => ({
    date: new Date(Date.UTC(2000, 0, 1 + i)).toISOString().slice(0, 10), adjustedClose: 100
  }));
  for (let i = 500; i < 5200; i += 350) {
    for (let j = 0; j < 22; j++) sessions[i + j].adjustedClose = 79;
    for (let j = 22; j < 25; j++) sessions[i + j].adjustedClose = 60;
  }
  const cfg = { sessions, developmentStart: sessions[300].date, testStart: sessions[600].date,
    confirmationStart: sessions[3000].date, signalEnd: sessions[5300].date, evaluationEnd: sessions[5699].date };
  assert.deepEqual(buildTopUpTrendStudy(cfg).assessment, {
    status: "candidate_for_prospective_validation", candidates: ["fixedDelay", "fixedSplit"]
  });
  const reversed = sessions.map((bar, i) => i > 3000 && bar.adjustedClose === 60 ? { ...bar, adjustedClose: 99 } : bar);
  assert.deepEqual(buildTopUpTrendStudy({ ...cfg, sessions: reversed }).assessment, {
    status: "no_robust_improvement", candidates: []
  });
});
