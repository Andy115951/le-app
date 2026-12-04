const assert = require("node:assert/strict");
const test = require("node:test");
const { qqqOpenClose, auditQqqReviewFillTransfer } = require("../lib/qqq-review-fill-transfer");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

test("the opening price uses the same adjustment basis as the adjusted close", () => {
  const row = { meta: { symbol: "QQQ", currency: "USD", dataGranularity: "1d" },
    timestamp: [Date.parse("1999-03-10") / 1000, Date.parse("2026-11-25") / 1000],
    indicators: { quote: [{ open: [22, 50], close: [25, 50] }], adjclose: [{ adjclose: [20, 40] }] } };
  const input = { chart: { result: [row] } };
  assert.deepEqual(qqqOpenClose(input), [
    { date: "1999-03-10", open: 17.6, close: 20 }, { date: "2026-11-25", open: 40, close: 40 }
  ]);
  row.indicators.quote[0].open[0] = null;
  assert.throws(() => qqqOpenClose(input), /Missing QQQ opening/);
});

test("later repricing cannot alter the rule trained on earlier cash or change its dates", () => {
  const price = { "2000-03-27": 200, "2000-04-10": 169, "2000-04-12": 157, "2016-05-02": 300, "2016-05-03": 247 };
  const market = [];
  for (let t = Date.parse("1986-01-02"); t <= Date.parse("2016-12-30"); t += 86_400_000) {
    const day = new Date(t);
    if (day.getUTCDay() % 6 === 0) continue;
    const date = day.toISOString().slice(0, 10);
    market.push({ date, adjustedClose: price[date] ?? (date > "2000-03-27" && date < "2000-06-01" ? 180 :
      date > "2016-05-02" ? 260 : 100) });
  }
  const qqq = market.filter(({ date }) => date >= "1999-03-10").map(({ date }) => ({
    date, open: 100, close: ["2000-04-12", "2000-04-14"].includes(date) ? 80 : 100
  }));
  const first = auditQqqReviewFillTransfer({ market, qqq, protocol });
  const second = auditQqqReviewFillTransfer({ market, protocol, qqq: qqq.map((row) =>
    row.date === "2016-05-05" ? { ...row, close: 150, open: 160 } : row) });
  assert.equal(first.selectedOnlyOnEarlierData.closeOnly.rule, "wait:1");
  assert.equal(first.selectedOnlyOnEarlierData.openAndCloseGuarded.rule, "earliest");
  assert.deepEqual(first.selectedOnlyOnEarlierData, second.selectedOnlyOnEarlierData);
  assert.notDeepEqual(first.holdout.close.rules["wait:1"], second.holdout.close.rules["wait:1"]);
  assert.deepEqual(first.holdout.close.reviewed, second.holdout.open.reviewed);
  assert.deepEqual(first.holdout.close.matchedEpisodes, ["2016-05-03"]);
});
