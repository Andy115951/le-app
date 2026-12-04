const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { extractSouthernNav } = require("../lib/qdii-southern-nav-check");
const { buildNormalizedDropStudy } = require("../lib/top-up-normalized-drop");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [from, through, csv, raw, ...extra] = process.argv.slice(2);
  if (!from || !through || !csv || extra.length) {
    throw new Error("Usage: study:top-up-normalized-drop -- <from> <through> <NASDAQ100.csv> [southern-i-raw-nav.json]");
  }
  const market = parseFredNdxCsv(readFileSync(csv, "utf8"));
  const quotes = raw ? extractSouthernNav(JSON.parse(readFileSync(raw, "utf8"))) : null;
  if (quotes?.some(({ date, unitNav, cumulativeNav }) => date <= through && Math.abs(unitNav - cumulativeNav) > 1e-5)) {
    throw new Error("The fund input needs a reconciled no-distribution NAV basis");
  }
  console.log(JSON.stringify(buildNormalizedDropStudy({ from, through, market, protocol,
    nav: quotes?.map(({ date, unitNav }) => ({ date, nav: unitNav })) }), null, 2));
} catch (error) {
  console.error("Volatility-normalized drop replay failed:", error.message);
  process.exitCode = 1;
}
