const assert = require("node:assert/strict");
const test = require("node:test");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const { auditSouthernReviewRelease } = require("../lib/qdii-southern-review-release");

const source = "https://www.nffund.com/fixture";
const terms = [["2030-01-01", "2030-01-31"], ["2030-02-01", "2030-02-28"], ["2030-03-01", "2030-03-29"]]
  .map(([from, through]) => ({
    shareCode: "021000", from, through,
    limits: [{ effective: from, published: from, limitCents: 90000, source }],
    nasdaqCalendar: { source: "https://www.nasdaq.com/fixture", closedDates: [] },
    mainlandCalendars: { sources: ["https://www.sse.com.cn/fixture"], closedRanges: [] },
    fundCalendar: { source, closedDates: [] }
  }));
const iso = (day) => day.toISOString().slice(0, 10);
const market = Array.from({ length: 112 }, (_, index) => new Date(Date.UTC(2029, 11, index + 8)))
  .filter((day) => day.getUTCDay() % 6 !== 0 && iso(day) <= "2030-03-29")
  .map((day) => {
    const date = iso(day);
    const drawdown = (date >= "2030-01-04" && date < "2030-03-01") || date >= "2030-03-28";
    return { date, adjustedClose: drawdown ? 79 : 100 };
  });
const nav = market.map(({ date }) => ({ date, nav: date === "2030-01-08" ? 0.9 : 1 }));

test("matches the same reviews across quota scenarios without scoring an unfinished episode", () => {
  const report = auditSouthernReviewRelease({ market, nav, terms, protocol });
  assert.equal(report.scope, "historical_published_nav_and_announced_terms_not_actual_orders");
  for (const { reviewed, scenarios } of Object.values(report.lots)) {
    assert.deepEqual(reviewed.map(({ entries, stages, status }) => [entries, stages, status]), [
      [["2030-01-07"], [20], "matched"], [["2030-03-29"], [20], "awaiting_mark"]
    ]);
    assert.ok(reviewed[0].mark > reviewed[0].entries[0]);
    assert.equal(reviewed[1].mark, null);
    for (const scenario of Object.values(scenarios)) {
      assert.deepEqual(scenario.matchedEpisodes, [reviewed[0].episode]);
      assert.deepEqual(scenario.excluded.map(({ status }) => status), ["awaiting_mark"]);
    }
  }
});

test("a favorable one-opening delay loses its edge when the original cutoff is missed", () => {
  const { lots } = auditSouthernReviewRelease({ market, nav, terms, protocol });
  const fixedOne = ({ fixed }) => fixed.results[1].releaseRule;
  assert.ok(fixedOne(lots[4000].scenarios.announced)[0].percent > 0);
  assert.equal(fixedOne(lots[4000].scenarios.announced)[1].percent, 0);
  assert.equal(fixedOne(lots[80000].scenarios.constant200)[0].percent, 0);
});

test("separates cutoff, queue and optional wait against the same reference", () => {
  const { lots } = auditSouthernReviewRelease({ market, nav, terms, protocol });
  for (const { executionAttribution: [settled, pending], scenarios } of Object.values(lots)) {
    assert.equal(settled.status, "priced");
    assert.equal(pending.status, "missing_settlement_window");
    assert.deepEqual(settled.paths.map(({ missedDates }) => missedDates), [[], ["2030-01-07"]]);
    for (const { scenarios: modes, accessPp } of settled.paths) {
      for (const { queuePp, waitPp, edgeVsUncappedTimelyPercent } of Object.values(modes)) {
        assert.ok(Math.abs(accessPp + queuePp + waitPp - edgeVsUncappedTimelyPercent) < 1e-10);
      }
    }
    const timely = settled.paths[0].scenarios.announced;
    assert.ok(Math.abs(timely.waitVsSameAccessEarliestPercent - scenarios.announced.fixed.results[1].releaseRule[0].percent) < 1e-10);
  }
  const [timely, late] = lots[80000].executionAttribution[0].paths;
  assert.ok(late.accessPp > 0);
  assert.equal(late.scenarios.announced.waitMovedPrincipalPercent, 0);
  assert.equal(timely.scenarios.constant200.waitMovedPrincipalPercent, 0);
  assert.ok(timely.scenarios.constant200.earliestMeanDelay > timely.scenarios.uncapped.earliestMeanDelay);
});

test("a queue that cannot settle stays separate from an immature review", () => {
  const constrained = terms.map((term) => ({ ...term, limits: term.limits.map((limit) => ({ ...limit, limitCents: 100 })) }));
  const { lots } = auditSouthernReviewRelease({ market, nav, terms: constrained, protocol });
  const [settled, pending] = lots[4000].executionAttribution;
  assert.equal(settled.status, "priced");
  assert.equal(settled.paths[0].scenarios.announced.status, "unmatched_principal");
  assert.equal(settled.paths[0].scenarios.uncapped.status, "matched");
  assert.equal(pending.status, "missing_settlement_window");
});

test("fails closed on a truncated endpoint or an unexplained missing NAV", () => {
  assert.throws(() => auditSouthernReviewRelease({ market, nav: nav.slice(0, -1), terms, protocol }),
    /matched Nasdaq\/NAV endpoint/);
  assert.throws(() => auditSouthernReviewRelease({ market, nav: nav.filter(({ date }) => date !== "2030-01-08"), terms, protocol }),
    /Missing close or NAV.*2030-01-08/);
});
