const assert = require("node:assert/strict");
const test = require("node:test");
const { adjustedQqqChart, reconcileEarlyNdx, auditEarlyQqqReviews, THROUGH } = require("../lib/qqq-early-review-replay");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const FIRST = "1999-03-10";
const chart = (stamps, adjusted) => ({ chart: { result: [{ meta: { symbol: "QQQ", currency: "USD", dataGranularity: "1d" },
  timestamp: stamps.map((date) => Date.parse(date) / 1000), indicators: { adjclose: [{ adjclose: adjusted }] } }] } });

test("a QQQ input cannot substitute a raw close for a missing adjusted price or shift the comparison boundary", () => {
  assert.deepEqual(adjustedQqqChart(chart([FIRST, THROUGH], [80, 100])), [{ date: FIRST, nav: 80 }, { date: THROUGH, nav: 100 }]);
  assert.throws(() => adjustedQqqChart(chart([FIRST, THROUGH], [null, 100])), /positive adjusted close/);
  assert.throws(() => adjustedQqqChart(chart([FIRST, "2014-12-30"], [80, 100])), /fixed 2014 boundary/);
});

test("the exact legacy EOD exception set cannot rewrite a conflicting Nasdaq observation", () => {
  const missing = { iTotalRecords: 1, iTotalDisplayRecords: 1, aaData: [{ TradeDate: "2002-01-29T00:00:00",
    TimeStamp: "2002-01-29T00:00:00", Currency: "", Value: 1519.33 }] };
  const holiday = { iTotalRecords: 0, iTotalDisplayRecords: 0, aaData: [] };
  const market = [
    { date: "1986-01-02", adjustedClose: 100 },
    { date: "2001-01-01", adjustedClose: 101 },
    { date: THROUGH, adjustedClose: 102 }
  ];
  assert.deepEqual(reconcileEarlyNdx(market, holiday, missing).map(({ date }) => date), ["1986-01-02", "2002-01-29", THROUGH]);
  const conflicting = [market[0], { date: "2002-01-29", adjustedClose: 1500 }, market[2]];
  assert.throws(() => reconcileEarlyNdx(conflicting, holiday, missing), /no conflict/);
  assert.throws(() => reconcileEarlyNdx(market, holiday, { ...missing, aaData: [null] }), /exceptions could not be verified/);
});

test("global and local-only QQQ review comparisons share the exact repricing calendar", () => {
  const schedule = { "2000-03-27": 200, "2000-04-10": 169, "2000-04-12": 157, "2008-01-15": 84, "2008-01-23": 79 };
  const market = [];
  for (let t = Date.parse("1986-01-02"); t <= Date.parse(THROUGH); t += 86_400_000) {
    const day = new Date(t);
    if (day.getUTCDay() % 6 === 0) continue;
    const date = day.toISOString().slice(0, 10);
    market.push({ date, adjustedClose: schedule[date] ?? (date > "2000-03-27" && date < "2000-06-01" ? 180 : 100) });
  }
  const qqq = market.filter(({ date }) => date >= FIRST).map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  const result = auditEarlyQqqReviews({ market, qqq, totalReturn: market, protocol });
  const { scenarios } = result;
  assert.equal(scenarios["global-qqqAdjusted"].reviewed.length, 1);
  assert.ok(scenarios["localOnly-qqqAdjusted"].reviewed.some(({ stages }) => stages.join() === "15,20"));
  assert.ok(scenarios["localOnly-qqqAdjusted"].reviewed.every(({ episode }) => episode !== scenarios["global-qqqAdjusted"].reviewed[0].episode));
  assert.deepEqual(scenarios["localOnly-qqqAdjusted"].oneOpeningByRound, scenarios["localOnly-ndxTotal"].oneOpeningByRound);
  assert.throws(() => auditEarlyQqqReviews({ market, qqq: qqq.slice(1), totalReturn: market, protocol }), /same sessions/);
});
