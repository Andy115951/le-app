const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { extractSouthernNav } = require("../lib/qdii-southern-nav-check");
const { buildRsiShortStudy } = require("../lib/top-up-rsi-short");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [from, through, marketPath, navPath, ...extra] = process.argv.slice(2);
  if (!through || !marketPath || extra.length) {
    throw new Error("Usage: study:top-up-rsi-short -- <from> <through> <NASDAQ100.csv> [southern-i-raw-nav.json]");
  }
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  const raw = navPath ? extractSouthernNav(JSON.parse(readFileSync(navPath, "utf8"))) : null;
  if (raw?.some(({ date, unitNav, cumulativeNav }) => date <= through && Math.abs(unitNav - cumulativeNav) > 0.00001)) {
    throw new Error("This study requires a verified NAV basis without cash distributions");
  }
  const nav = raw?.map(({ date, unitNav }) => ({ date, nav: unitNav }));
  console.log(JSON.stringify(buildRsiShortStudy({ market, nav, protocol, from, through }), null, 2));
} catch (error) {
  console.error("Nasdaq RSI timing replay failed:", error.message);
  process.exitCode = 1;
}
