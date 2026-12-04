const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpEntryRisk, replayEntryPath, bandFor } = require("../lib/top-up-entry-risk");

test("a cash reserve cuts loss before release, but a later high price buys fewer units", () => {
  const prices = Array.from({ length: 64 }, (_, i) => ({ nav: i === 10 ? 0.6 : i < 22 ? 1 : 1.1 }));
  const days = prices.map((_, navIndex) => ({ navIndex, headroom: 100 }));
  const run = (initial, lag) => replayEntryPath({ days, prices, principal: 100, initial, lag, feeBps: 0, minimum: 1 });
  const earliest = run(100, 0), split = run(50, 22);
  assert.equal(earliest.worstLossFromPrincipalPercent, -40);
  assert.ok(Math.abs(split.worstLossFromPrincipalPercent + 20) < 1e-8);
  assert.equal(split.pendingCents, 0);
  assert.ok(split.units < earliest.units);
  assert.ok(split.terminalValue < earliest.terminalValue);
});

test("drawdown bands are inclusive at the lower threshold", () => {
  assert.deepEqual([9.99, 10, 14.99, 15, 19.99, 20].map(bandFor),
    ["under10", "10to15", "10to15", "15to20", "15to20", "atLeast20"]);
});

test("unknown quota stops results from that point but does not remove an earlier fully known cohort", () => {
  const market = Array.from({ length: 365 * 7 }, (_, i) => ({
    date: new Date(Date.UTC(2029, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100
  })).filter(({ date }) => ![0, 6].includes(new Date(date).getUTCDay()));
  const nav = market.map(({ date }) => ({ date, nav: 1 }));
  const report = buildTopUpEntryRisk({ market, nav, fromYear: 2031, testYear: 2032, confirmationYear: 2033,
    through: market.at(-1).date, dealing: { calendarMode: "jointNavProxy", capMode: "periods",
      limitPeriods: [{ from: "2031-01-01", through: "2032-12-31", limitCents: 300000 }] } });
  assert.ok(report.all.paired > 0);
  assert.ok(report.all.unknownQuota > 0);
  assert.ok(report.lots.filter(({ outcomes }) => outcomes).every(({ mark }) => mark <= "2032-12-31"));
  assert.equal(report.all.paired + report.all.unknownQuota, report.all.windows);
  assert.equal(report.depthBands.atLeast20.paired, 0);
});
