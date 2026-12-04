const assert = require("node:assert/strict");
const test = require("node:test");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const terms2024 = require("../research-protocols/southern-i-announced-terms-2024.json");
const terms2025 = require("../research-protocols/southern-i-announced-terms-2025.json");
const { makeAnnouncedSessions, buildSouthernTermsReplay, buildSouthernAllArrivals } = require("../lib/qdii-southern-terms-replay");
const { fillTrace } = require("../lib/top-up-burst-study");

const notice = "https://www.nffund.com/fixture";
const terms = {
  shareCode: "021000", from: "2030-01-01", through: "2030-06-28",
  limits: [
    { effective: "2030-01-01", published: "2029-12-31", limitCents: 100000, source: notice },
    { effective: "2030-04-01", published: "2030-03-29", limitCents: 20000, source: notice }
  ],
  nasdaqCalendar: { source: "https://www.nasdaq.com/fixture", closedDates: ["2030-01-01"] },
  mainlandCalendars: { sources: ["https://www.sse.com.cn/fixture", "https://www.szse.cn/fixture"],
    closedRanges: [["2030-04-01", "2030-04-01"]] },
  fundCalendar: { source: notice, closedDates: ["2030-02-01"] }
};
const market = Array.from({ length: 220 }, (_, i) => {
  const date = new Date(Date.UTC(2029, 11, i + 1));
  return { date: date.toISOString().slice(0, 10), adjustedClose: 100 * 1.001 ** i };
}).filter(({ date }) => ![0, 6].includes(new Date(date).getUTCDay()) && date !== "2030-01-01");
const nav = market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose / 100 }));

test("known closures do not need NAV; missing prices on required dates cannot turn into closures", () => {
  const rows = makeAnnouncedSessions({ terms, market, nav: nav.filter(({ date }) => date !== "2030-02-01") });
  assert.ok(!rows.some(({ date }) => ["2030-01-01", "2030-02-01", "2030-04-01"].includes(date)));
  assert.equal(rows.find(({ date }) => date === "2030-04-02").grossCents, 20000);
  assert.equal(rows.find(({ date }) => date === "2030-04-02").priorCloseDate, "2030-04-01");
  assert.throws(() => makeAnnouncedSessions({ terms, market, nav: nav.filter(({ date }) => date !== "2030-04-02") }),
    /Missing close or NAV.*2030-04-02/);
  assert.throws(() => makeAnnouncedSessions({ terms, market: market.filter(({ date }) => date !== "2030-04-01"), nav }),
    /Missing close or NAV.*2030-04-01/);
});

test("changing quota dates changes large-lot actual fills but leaves a small lot unchanged", () => {
  const result = buildSouthernTermsReplay({ terms, market, nav, protocol });
  const small = result.budgets[0].paydays[0], large = result.budgets[1].paydays[0];
  assert.equal(large.windows.length, small.windows.length);
  assert.equal(small.policies.earliest.announcedVsConstantFillChanged, 0);
  assert.equal(result.markAfterSessions, 27);
  assert.equal(result.releaseSessions, 22);
  const before = large.windows.find(({ date }) => date === "2030-01-02");
  const after = large.windows.find(({ date }) => date === "2030-04-02");
  assert.equal(before.scores.announced.outcomes.earliest.lastFill, "2030-01-02");
  assert.ok(before.scores.constant200.outcomes.earliest.lastFill > before.date);
  assert.deepEqual(after.scores.announced.outcomes.earliest.trace, after.scores.constant200.outcomes.earliest.trace);
  assert.equal(after.scores.announced.outcomes.fixed22.investedCents, large.windows[0].scores.announced.outcomes.earliest.investedCents);
  assert.equal(after.scores.announced.outcomes.fixed22.trace.slice(22).reduce((sum, amount) => sum + amount, 0), 40000);
  assert.equal(after.scores.announced.outcomes.earliest.investedCents, large.windows[0].scores.announced.outcomes.earliest.investedCents);
  assert.throws(() => buildSouthernTermsReplay({ terms: { ...terms, limits: [{ ...terms.limits[0], published: "2030-01-03" }] },
    market, nav, protocol }), /dated Southern I notice timeline/);
});

test("2025 direct-sale notices preserve the I-class cap across the A/C-only change", () => {
  const syntheticMarket = Array.from({ length: 396 }, (_, i) => new Date(Date.UTC(2024, 11, i + 1)))
    .filter((day) => ![0, 6].includes(day.getUTCDay()))
    .map((day) => ({ date: day.toISOString().slice(0, 10), adjustedClose: 100 }));
  const syntheticNav = syntheticMarket.map(({ date }) => ({ date, nav: 1 }));
  const rows = makeAnnouncedSessions({ terms: terms2025, market: syntheticMarket, nav: syntheticNav });
  const caps = Object.fromEntries(rows.map(({ date, grossCents }) => [date, grossCents]));
  assert.equal(caps["2025-01-02"], 5000000);
  assert.equal(caps["2025-01-08"], 1000000);
  assert.equal(caps["2025-01-09"], undefined);
  assert.equal(caps["2025-01-13"], 100000);
  assert.equal(caps["2025-09-29"], 50000000);
  assert.equal(caps["2025-10-20"], 10000000);
  assert.equal(caps["2025-10-31"], 10000000);
  assert.equal(caps["2025-11-20"], 2000000);
  assert.equal(caps["2025-12-08"], 200000);
  assert.throws(() => makeAnnouncedSessions({ terms: { ...terms2025, evidenceSources: ["https://pdf.dfcfw.com/other.pdf"] },
    market: syntheticMarket, nav: syntheticNav }), /official notice and calendar URLs/);
});

test("2024 applies the direct-sale minimum and cap notices independently", () => {
  const syntheticMarket = Array.from({ length: 307 }, (_, i) => new Date(Date.UTC(2024, 2, i + 1)))
    .filter((day) => ![0, 6].includes(day.getUTCDay()))
    .map((day) => ({ date: day.toISOString().slice(0, 10), adjustedClose: 100 }));
  const syntheticNav = syntheticMarket.map(({ date }) => ({ date, nav: 1 }));
  const rows = makeAnnouncedSessions({ terms: terms2024, market: syntheticMarket, nav: syntheticNav });
  const byDate = new Map(rows.map((row) => [row.date, row]));
  const termsOn = (date) => [byDate.get(date).grossCents, byDate.get(date).minOrderCents];
  assert.deepEqual(termsOn("2024-04-02"), [100000000, 100]);
  assert.deepEqual(termsOn("2024-04-22"), [10000000, 100]);
  assert.deepEqual(termsOn("2024-04-23"), [10000000, 1000]);
  assert.deepEqual(termsOn("2024-07-11"), [100000, 1000]);
  assert.deepEqual(termsOn("2024-11-07"), [20000000, 1000]);
  assert.equal(byDate.has("2024-09-17"), false);
  assert.throws(() => makeAnnouncedSessions({ terms: { ...terms2024, minimums: terms2024.minimums.slice(1) },
    market: syntheticMarket, nav: syntheticNav }), /dated Southern I order minimum/);

  const plan = [{ ...byDate.get("2024-04-23"), i: 0, deposit: true, headroom: 900 },
    { ...byDate.get("2024-04-24"), i: 1, deposit: false, headroom: 1000 }];
  assert.deepEqual(fillTrace(plan, 1000, protocol).amounts, [0, 1000]);
});

test("all-arrival replay counts prior-close triggers separately from changed fills", () => {
  const shockedMarket = market.map((row) => ["2030-01-07", "2030-04-01"].includes(row.date)
    ? { ...row, adjustedClose: row.adjustedClose * 0.97 } : row);
  const report = buildSouthernAllArrivals({ terms, market: shockedMarket, nav, protocol });
  const small = report.budgets[0], large = report.budgets[1];
  assert.equal(report.maturedArrivals, report.modeledDays - 27);
  assert.equal(small.matchedArrivals, report.maturedArrivals);
  assert.equal(small.policies.earliest.changedFills, 0);
  assert.equal(small.policies.earliest.meanEdgePercent, 0);
  const smallDrop = small.policies.afterDrop, largeDrop = large.policies.afterDrop;
  assert.deepEqual(smallDrop.triggeringDates.map(({ date, priorCloseDate }) => [date, priorCloseDate]),
    [["2030-01-08", "2030-01-07"], ["2030-04-02", "2030-04-01"]]);
  assert.equal(smallDrop.plannedWait, 2);
  assert.equal(smallDrop.changedFills, 2);
  assert.equal(smallDrop.changedLosses, 2);
  assert.equal(largeDrop.plannedWait, 2);
  assert.equal(largeDrop.changedFills, 1);
  assert.equal(largeDrop.triggeringDates[1].changed, false);
  assert.equal(largeDrop.triggeringDates[1].edgePercent, 0);
  assert.ok(Math.abs(smallDrop.meanEdgePercent - smallDrop.changedMeanEdgePercent * 2 / small.matchedArrivals) < 1e-12);
});

test("continuous all-arrival replay recovers crossing dates only across verified closures", () => {
  const first = { ...terms, through: "2030-03-31", limits: terms.limits.slice(0, 1),
    mainlandCalendars: { ...terms.mainlandCalendars, closedRanges: [] } };
  const second = {
    ...terms, from: "2030-04-02", limits: terms.limits.slice(1),
    nasdaqCalendar: { ...terms.nasdaqCalendar, closedDates: [] },
    mainlandCalendars: { ...terms.mainlandCalendars, closedRanges: [] },
    fundCalendar: { ...terms.fundCalendar, closedDates: [] },
    precedingClosures: [{ date: "2030-04-01", sources: [terms.nasdaqCalendar.source, ...terms.mainlandCalendars.sources] }]
  };
  const closedMarket = market.filter(({ date }) => date !== "2030-04-01");
  const replay = (terms, quotes = closedMarket) => buildSouthernAllArrivals({ terms, protocol, market: quotes, nav });
  const joined = replay([first, second]);
  const before = replay(first), after = replay(second);
  assert.equal(joined.bridgedClosures[0].date, "2030-04-01");
  assert.equal(joined.crossPeriodArrivals, 27);
  assert.equal(joined.maturedArrivals, before.maturedArrivals + after.maturedArrivals + 27);
  const b = joined.budgets[1];
  assert.equal(b.crossPeriod.matchedArrivals, 27);
  const old = [before, after].reduce((sum, row) => {
    const { matchedArrivals, policies } = row.budgets[1];
    return sum + matchedArrivals * policies.fixed1.meanEdgePercent;
  }, 0);
  const preserved = b.matchedArrivals * b.policies.fixed1.meanEdgePercent -
    b.crossPeriod.matchedArrivals * b.crossPeriod.policies.fixed1.meanEdgePercent;
  assert.ok(Math.abs(old - preserved) < 1e-10);
  const mismatch = /no overlaps or unverified calendar gaps/;
  assert.throws(() => replay([first, { ...second, precedingClosures: [] }]), mismatch);
  assert.throws(() => replay([first, second], market), mismatch);
  assert.throws(() => replay([first, { ...second, precedingClosures: [
    { ...second.precedingClosures[0], sources: [notice, terms.nasdaqCalendar.source, terms.mainlandCalendars.sources[0]] }
  ] }]), mismatch);
  assert.throws(() => replay([first, first]), mismatch);
});

test("path risk values published NAV on a closed day without adding a fill", () => {
  const flat = nav.map(({ date }) => ({ date, nav: 1 }));
  const troughDate = terms.fundCalendar.closedDates[0];
  const markedTrough = flat.map((row) => row.date === troughDate ? { ...row, nav: 0.6 } : row);
  const replay = (nav, pathRisk, schedule = protocol) => buildSouthernAllArrivals({ terms, market, nav, pathRisk, protocol: schedule });
  const baseline = replay(flat, true).budgets[0];
  const risky = replay(markedTrough, true).budgets[0];
  assert.equal(baseline.pathRisk.policies.earliest.p90PrincipalLossPercent, 0);
  assert.equal(risky.pathRisk.policies.earliest.p90PrincipalLossPercent, 40);
  assert.ok(risky.pathRisk.policies.fixed22.meanPrincipalLossImprovementPoints > 0);
  assert.ok(risky.pathRisk.policies.fixed22.meanMaxDrawdownImprovementPoints > 0);
  assert.equal(risky.pathRisk.policies.fixed22.meanTerminalEdgePercent, 0);
  assert.deepEqual(risky.policies, baseline.policies);
  assert.deepEqual(replay(markedTrough, false).budgets[0].policies, risky.policies);

  const withFee = replay(flat, true, { ...protocol, purchaseFeeBps: 100 }).budgets[0].pathRisk;
  assert.ok(Math.abs(withFee.policies.earliest.meanPrincipalLossPercent - (1 - 1 / 1.01) * 100) < 1e-10);
});
