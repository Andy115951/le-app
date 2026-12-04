const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { extractSouthernNav } = require("../lib/qdii-southern-nav-check");
const { buildSouthernNavSignalStudy } = require("../lib/qdii-southern-nav-signal");
const terms = require("../research-protocols/southern-i-announced-terms-2026.json");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [marketPath, navPath, receiptsPath, ...extra] = process.argv.slice(2);
  if (!marketPath || !navPath || extra.length) {
    throw new Error("Usage: study:qdii-southern-nav-signal -- <NASDAQ100.csv> <southern-i-raw-nav.json> [nav-receipts.json]");
  }
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  const raw = extractSouthernNav(json(navPath));
  if (raw.some(({ date, unitNav, cumulativeNav }) => date <= terms.through && Math.abs(unitNav - cumulativeNav) > 0.00001)) {
    throw new Error("The current study assumes no distributions; reconcile declared dividends separately");
  }
  const nav = raw.map(({ date, unitNav }) => ({ date, nav: unitNav }));
  console.log(JSON.stringify(buildSouthernNavSignalStudy({ terms, protocol, market, nav, receipts: receiptsPath ? json(receiptsPath) : undefined }), null, 2));
} catch (error) {
  console.error("Southern I NAV-signal study failed:", error.message);
  process.exitCode = 1;
}
