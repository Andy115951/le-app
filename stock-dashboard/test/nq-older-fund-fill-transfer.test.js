const assert = require("node:assert/strict");
const test = require("node:test");
const { auditOlderFundFillTransfer } = require("../lib/nq-older-fund-fill-transfer");

test("older transfer replays disjoint periods using fixed pre-2015 models and paired rank coverage", () => {
  const nonSessions = new Set(["2021-04-02", "2021-12-24"]);
  const market = Array.from({ length: 9250 }, (_, i) => new Date(Date.UTC(1999, 0, i + 1))).filter((day) =>
    ![0, 6].includes(day.getUTCDay()) && !nonSessions.has(day.toISOString().slice(0, 10))).map((day, i) => ({
    date: day.toISOString().slice(0, 10), adjustedClose: 100 + i / 80 + i % 17
  }));
  const observations = market.filter(({ date }) => date >= "2001-01-01").map(({ date }, i) => ({ date, value: 20 + i % 21 }));
  const nav = (from) => market.filter(({ date }) => date >= from)
    .map(({ date, adjustedClose }, i) => ({ date, nav: adjustedClose + i % 5 }));
  const protocol = { shareCode: "021000", waitSessions: 22, budgetCents: 4000, ordinaryCents: 16000, purchaseFeeBps: 0 };
  const input = {
    market, observations, cathayNav: nav("2011-01-01"), targetNav: nav("2014-01-01"), protocol, extend: true
  };
  const result = auditOlderFundFillTransfer(input);
  const fixed = result.variants.price.training;
  assert.ok(fixed.trainingDays > 500 && fixed.lastMark < "2014-12-18");
  for (const { training, windows, joint } of Object.values(result.variants)) {
    assert.deepEqual(training, fixed);
    assert.equal(windows.length, 4);
    assert.ok(windows.every((window, i) => i === 0 || windows[i - 1].through < window.from));
    assert.equal(joint.windows, 4);
    assert.equal(joint.lanes, 72);
    assert.equal(joint.models.fixedNav.zero.totalHoldDays, windows.reduce((n, w) =>
      n + w.costBreakpoints.models.fixedNav.zero.totalHoldDays, 0));
    const active = joint.models.fixedNav.bestActiveEveryGroup;
    if (active) assert.equal(active.activeGroups, 4);
    for (const window of windows) {
      assert.equal(window.costBreakpoints.lanes, 18);
      const r = window.scenarios[20000][0].paydays[1].costs[10].results;
      assert.deepEqual(Object.keys(r), ["fixedIndex", "fixedNav"]);
      assert.ok(r.fixedNav.eligible > 0);
    }
  }
  const tail = auditOlderFundFillTransfer({ ...input, tailOnly: true });
  assert.equal(tail.tailOnly, true);
  assert.deepEqual(tail.variants.price.training, fixed);
  for (const { windows, joint } of Object.values(tail.variants)) {
    assert.equal(joint.lanes, 72);
    assert.equal(joint.tailOnly, true);
    for (const [cost, breakpoint] of [[0, "zero"], [10, "maxPremium"]]) for (const key of ["fixedNav", "fixedIndex"]) {
      let waits = 0;
      for (const window of windows) for (const sizes of Object.values(window.scenarios)) {
        for (const { budgetCents, paydays } of sizes) for (const { costs } of Object.values(paydays)) {
          const { forecast, fixedMenu, flexible } = costs[cost];
          waits += forecast.results[key].holdDays;
          if (budgetCents === 4000) {
            assert.equal(forecast.actionableDays, 0);
            assert.equal(forecast.results[key].edgePercent, 0);
          }
          if (fixedMenu.status === "exact_on_common_settled_tail_windows") {
            assert.ok(flexible.edgePercent >= fixedMenu.edgePercent - 1e-8);
          }
        }
      }
      assert.equal(joint.models[key][breakpoint].totalHoldDays, waits);
    }
  }
});
