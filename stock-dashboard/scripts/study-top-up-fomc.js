const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");
const { extractSouthernNav } = require("../lib/qdii-southern-nav-check");
const { prepareSouthernDealing, reserveModeledDca } = require("../lib/qdii-southern-minimum-study");
const { pairedHoldoutCalendar } = require("../lib/top-up-five-day-transfer");
const { announcedDates, scoreFomcBlock } = require("../lib/top-up-fomc-short");
const calendar = require("../research-protocols/fomc-announced-schedule-2015-2026.json");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [through, marketPath, cathayPath, southernPath, ...extra] = process.argv.slice(2);
  if (!through || !marketPath || !cathayPath || !southernPath || extra.length) {
    throw new Error("Usage: study:top-up-fomc -- <through> <NASDAQ100.csv> <cathay-nav.json> <southern-i-nav.json>");
  }
  const read = (path) => readFileSync(path, "utf8");
  const market = parseFredNdxCsv(read(marketPath)).filter(({ date }) => date !== "2019-04-19");
  const { series: cathay } = prepareQdiiNavBasis(JSON.parse(read(cathayPath)));
  const southernRaw = extractSouthernNav(JSON.parse(read(southernPath)));
  if (southernRaw.some(({ date, unitNav, cumulativeNav }) => date <= through && Math.abs(unitNav - cumulativeNav) > 1e-5)) {
    throw new Error("Reconcile distributions before comparing Southern purchase values");
  }
  const southern = southernRaw.map(({ date, unitNav: nav }) => ({ date, nav }));
  const paired = pairedHoldoutCalendar(market, { cathay, southern }, "2025-01-01", through);
  const score = (from, through, nav) => scoreFomcBlock(reserveModeledDca(
    prepareSouthernDealing({ from, through, nav, market, protocol }).rows, protocol.ordinaryCents, 20000, 100),
  announcedDates(calendar, from, through), protocol);
  console.log(JSON.stringify({ scope: "original_scheduled_dates_only_historical_not_policy_surprise_or_prospective",
    through, cathay2015to2019: score("2015-01-01", "2019-12-31", cathay), cathay2020to2024: score("2020-01-01", "2024-12-31", cathay),
    pairedFrom2025: Object.fromEntries(Object.entries(paired.nav).map(([fund, nav]) => [fund, score("2025-01-01", through, nav)])) }, null, 2));
} catch (error) {
  console.error("FOMC calendar timing replay failed:", error.message);
  process.exitCode = 1;
}
