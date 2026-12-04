const assert = require("node:assert/strict");
const test = require("node:test");
const { pairedFundCalendars, assertFundReviewEpisodes, qdiiReviewDelayProfiles } = require("../lib/qdii-review-delay-profiles");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

test("the common dealing proxy is the intersection and keeps each NAV distinct", () => {
  const early = "2030-01-02", later = "2030-01-03", through = "2030-02-01";
  const calendar = (dates, nav) => dates.map((date) => ({ date, nav }));
  const native = { a: calendar([early, later, through], 1), b: calendar([early, through], 3) };
  assert.deepEqual(pairedFundCalendars(native, through), { a: calendar([early, through], 1), b: calendar([early, through], 3) });
  assert.throws(() => pairedFundCalendars(native, later), /share the valuation endpoint/);
});

test("do not report a fund transfer after quietly losing or replacing a QQQ episode", () => {
  const qqq = [{ episode: "2030-01-02" }, { episode: "2030-02-05" }];
  const funds = { "common/cathay": qqq, "common/guangfa": qqq, "common/dacheng": qqq };
  assert.doesNotThrow(() => assertFundReviewEpisodes(funds, qqq));
  assert.throws(() => assertFundReviewEpisodes({ ...funds, "common/cathay": qqq.slice(1) }, qqq), /same mature market episodes/);
});

test("fund replays keep the same triggers while distinct NAV creates distinct timing payoffs", () => {
  const market = [];
  for (let t = Date.parse("2013-01-02"); t <= Date.parse("2016-12-30"); t += 86_400_000) {
    if (new Date(t).getUTCDay() % 6 === 0) continue;
    const date = new Date(t).toISOString().slice(0, 10);
    const adjustedClose = date === "2015-05-04" ? 84 : date > "2015-05-04" && date < "2015-05-12" ? 79 : 100;
    market.push({ date, adjustedClose });
  }
  const fund = (reprice) => market.map(({ date }, i) => ({ date, nav: reprice ? 1 + (i % 7) / 10 : 1 }));
  const { profiles } = qdiiReviewDelayProfiles({ market, protocol, through: "2016-12-30",
    funds: { cathay: fund(false), guangfa: fund(true), dacheng: fund(false) } });
  const [a, b] = [profiles["common/cathay"][0], profiles["common/guangfa"][0]];
  assert.deepEqual([a.episode, a.entries, a.mark], [b.episode, b.entries, b.mark]);
  assert.deepEqual(a.stages, [15, 20]);
  assert.equal(a.lanes[0].zeroCost[0]["1"], 0);
  assert.notEqual(b.lanes[0].zeroCost[0]["1"], 0);
});
